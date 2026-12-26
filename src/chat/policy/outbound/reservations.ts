import {
  channelOf,
  idempotentKey,
  isGovernedTarget,
  makeId,
  normalizeCause,
  normalizeTarget,
  readTier,
  resolveConfig,
} from './helpers.ts'
import { LEDGER_TTL_MS, RESERVE_REASONS } from './constants.ts'

export interface AdmitOptions {
  at?: number
  to?: string
  moduleId?: string
  itemId?: string
  cause?: { kind?: string; [key: string]: unknown }
  origin?: string
  allowDefer?: boolean
  [key: string]: unknown
}

export interface CommitOptions {
  outcome?: string
  deliveryId?: string
  reason?: string
  [key: string]: unknown
}
export interface ReleaseOptions {
  outcome?: string
  deliveryId?: string
  reason?: string
  [key: string]: unknown
}

export function createReservations({
  getConfig, log, now, stats, ledger, pickSource, ensureOwnerFresh,
}) {
  const { saveLedger, getItem, putItem, setState, sweepExpired, trimLedger, supersede } = ledger
  const reservations = new Map()

  const settled = new Map()

  function admit(ask: AdmitOptions = {}) {
    try {
      stats.admitted++
      const at = Number.isFinite(ask.at) ? Number(ask.at) : now()
      const cfg = resolveConfig(getConfig)
      ensureOwnerFresh(cfg)
      const tier = readTier(cfg)
      const to = normalizeTarget(ask.to)
      const moduleId = String(ask.moduleId ?? '')
      const itemId = String(ask.itemId ?? '')
      const { kind: causeKind, raw: causeRaw } = normalizeCause(ask.cause)

      if (causeKind === 'delegation') {
        stats.allowed++
        return { action: 'allow', reason: 'delegation', cause: causeKind, managed: false }
      }

      let cause = causeKind
      if (cause === 'reply') {
        const chatId =
          causeRaw && causeRaw.chatId !== undefined ? normalizeTarget(causeRaw.chatId) : null
        if (chatId !== null && chatId !== to) cause = 'background'
      }

      if (!isGovernedTarget(to, cfg)) {
        stats.allowed++
        stats.passThrough++
        return { action: 'allow', reason: 'out-of-scope', cause, managed: false }
      }

      if (tier === 'pass') {
        stats.allowed++
        stats.passThrough++
        return { action: 'allow', reason: 'tier-pass', cause, managed: false }
      }

      const picked = pickSource()
      if (!picked.policy) {
        if (picked.missing) {
          stats.denied++
          return { action: 'deny', reason: 'policy-error', cause, managed: false }
        }

        stats.allowed++
        stats.passThrough++
        return { action: 'allow', reason: 'no-policy-source', cause, managed: false }
      }
      if (!picked.ready) {
        stats.denied++
        return { action: 'deny', reason: 'policy-error', cause, managed: true, policy: picked.name }
      }

      let reserved
      try {
        reserved = picked.policy.reserve({ to, sourceModule: moduleId, itemId, at })
      } catch (err) {
        stats.errors++
        log(
          `[outbound-policy] 策略源 reserve 抛错，按 policy-error 处理：${err && err.message ? err.message : err}`,
        )
        stats.denied++
        return { action: 'deny', reason: 'policy-error', cause, managed: true, policy: picked.name }
      }
      if (!reserved || reserved.ok !== true || !reserved.reserveId) {
        const rawReason = reserved && reserved.reason ? String(reserved.reason) : 'error'
        const reason = RESERVE_REASONS.includes(rawReason) ? rawReason : 'error'
        stats.denied++
        return { action: 'deny', reason, cause, managed: true, policy: picked.name }
      }

      const reserveId = String(reserved.reserveId)

      if (tier === 'broker' && ask.allowDefer) {
        const deliveryId = makeId('dlv', at)
        const key = idempotentKey(moduleId, itemId, to, channelOf(to))
        supersede(key)
        putItem({
          deliveryId,
          moduleId,
          itemId,
          to,
          channel: channelOf(to),
          state: 'pending',
          at,
          updatedAt: at,
          ttl: LEDGER_TTL_MS,
          managed: true,
          cause,
          key,
          reserveId,
          policySource: picked.name,
        })
        reservations.set(reserveId, {
          policyName: picked.name,
          policy: picked.policy,
          key,
          deliveryId,
        })
        sweepExpired()
        trimLedger()
        saveLedger()
        stats.deferred++
        return {
          action: 'defer',
          reason: 'tier-broker',
          reserveId,
          deliveryId,
          cause,
          managed: true,
          policy: picked.name,
        }
      }

      const deliveryId = makeId('dlv', at)
      const key = idempotentKey(moduleId, itemId, to, channelOf(to))
      reservations.set(reserveId, {
        policyName: picked.name,
        policy: picked.policy,
        key,
        deliveryId,
        deferred: false,
      })
      stats.allowed++
      return {
        action: 'allow',
        reserveId,
        deliveryId,
        cause,
        managed: true,
        policy: picked.name,
        tier,
      }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] admit 异常已收敛为 deny：${err && err.message ? err.message : err}`)
      return { action: 'deny', reason: 'error', cause: 'background', managed: false }
    }
  }

  function callCommit(p, reserveId, payload) {
    if (!p || typeof p.commit !== 'function') return { ok: false, reason: 'missing' }
    try {
      const r = p.commit(reserveId, payload)
      if (r && r.ok === false) return { ok: false, reason: String(r.reason || 'error') }
      return { ok: true }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] 策略源 commit 抛错：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  function callRelease(p, reserveId, payload) {
    if (!p || typeof p.release !== 'function') return { ok: false, reason: 'missing' }
    try {
      const r = p.release(reserveId, payload)
      if (r && r.ok === false) return { ok: false, reason: String(r.reason || 'error') }
      return { ok: true }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] 策略源 release 抛错：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  function commit(reserveId, payload: CommitOptions = {}) {
    try {
      const id = String(reserveId ?? '')
      if (!id) return { ok: false, reason: 'invalid-reserve' }
      if (settled.has(id)) return { ok: false, reason: 'settled' }
      const res = reservations.get(id)
      if (!res) return { ok: false, reason: 'unknown-reserve' }

      const outcomeRaw = String(payload && payload.outcome ? payload.outcome : 'sent').toLowerCase()
      const outcome = ['sent', 'queued', 'uncertain', 'failed'].includes(outcomeRaw)
        ? outcomeRaw
        : 'failed'
      const deliveryId = payload && payload.deliveryId ? String(payload.deliveryId) : res.deliveryId
      const at = now()

      const item = getItem(deliveryId)
      if (item) {
        if (outcome === 'sent') setState(item, 'sent')
        else if (outcome === 'queued') setState(item, 'pending')
        else if (outcome === 'uncertain') setState(item, 'uncertain')
        else
          setState(item, 'failed', {
            failReason: String((payload && payload.reason) || 'commit-failed'),
          })
      }

      const policyRes = callCommit(res.policy, id, { deliveryId, outcome })
      reservations.delete(id)
      settled.set(id, { outcome, at })
      if (settled.size > 500) {
        const first = settled.keys().next()
        if (!first.done) settled.delete(first.value)
      }
      stats.committed++
      if (item) saveLedger()
      return { ok: true, outcome, deliveryId, policy: res.policyName, policyResult: policyRes }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] commit 异常已收敛：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  function release(reserveId, payload: ReleaseOptions = {}) {
    try {
      const id = String(reserveId ?? '')
      if (!id) return { ok: false, reason: 'invalid-reserve' }
      if (settled.has(id)) return { ok: false, reason: 'settled' }
      const res = reservations.get(id)
      if (!res) return { ok: false, reason: 'unknown-reserve' }

      const reason = String((payload && payload.reason) || 'released')

      const item = getItem(res.deliveryId)
      if (item && item.state === 'pending') setState(item, 'dropped', { dropReason: reason })

      const policyRes = callRelease(res.policy, id, { reason })
      reservations.delete(id)
      settled.set(id, { outcome: 'released', at: now() })
      stats.released++
      if (item) saveLedger()
      return {
        ok: true,
        reason,
        deliveryId: res.deliveryId,
        policy: res.policyName,
        policyResult: policyRes,
      }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] release 异常已收敛：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  return { admit, commit, release }
}
