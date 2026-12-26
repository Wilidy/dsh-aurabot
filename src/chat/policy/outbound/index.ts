import { createLedger } from './ledger.ts'
import {
  channelOf,
  idempotentKey,
  isGovernedTarget,
  makeId,
  normalizeTarget,
  ownerSignature,
  readTier,
  resolveConfig,
  textBytes,
} from './helpers.ts'
import { ACTIVE_MODES, LEDGER_TTL_MS, MAX_TEXT_BYTES, POLICY_READY_STATE } from './constants.ts'
import { createStatus } from './status.ts'
import { createDelivery } from './delivery.ts'
import { createReservations } from './reservations.ts'

export type { AdmitOptions, CommitOptions, ReleaseOptions } from './reservations.ts'

export interface CreateOutboundPolicyOptions {
  getConfig?: (() => Record<string, any>) | Record<string, any>
  dataDir?: string | null
  log?: (message: string) => void
  now?: () => number
  hooks?: { fsSync?: boolean; [key: string]: unknown }
  send?: (to: string, text: string, extra?: Record<string, unknown>) => unknown
  hostDelegate?: unknown
}

export interface SubmitOptions {
  at?: number
  moduleId?: string
  itemId?: string
  to?: string
  channel?: string
  text?: string
  link?: string
  cause?: { kind?: string; [key: string]: unknown }
  [key: string]: unknown
}

export type SubmitHostOptions = Omit<CreateOutboundPolicyOptions, 'dataDir'>

export function createOutboundPolicy(opts: CreateOutboundPolicyOptions = {}) {
  const getConfig = opts.getConfig
  const dataDir = opts.dataDir || null
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const hooks = opts.hooks || {}

  let deliverer = typeof opts.send === 'function' ? opts.send : null
  const currentDeliverer = () => deliverer

  const fsEnabled = hooks.fsSync !== false && Boolean(dataDir)

  const sources = new Map()

  let activeMode = 'auto'
  const currentMode = () => activeMode

  const stats = {
    admitted: 0,
    allowed: 0,
    denied: 0,
    deferred: 0,
    passThrough: 0,
    committed: 0,
    released: 0,
    submitted: 0,
    errors: 0,
  }

  let lastOwner = ''
  const ledger = createLedger({
    dataDir,
    log,
    now,
    fsEnabled,
    stats,
    onDiscard(item, reason) {
      if (item.reserveId) release(item.reserveId, { reason })
    },
  })
  const {
    items,
    saveLedger,
    getItem,
    ledgerArray,
    putItem,
    setState,
    sweepExpired,
    trimLedger,
    dropPending,
    supersede,
  } = ledger

  function stateOf(policy) {
    try {
      const s = typeof policy.state === 'function' ? policy.state() : policy.state
      const v = String(s || '').trim()
      return ['configured', 'running', 'ready', 'error'].includes(v) ? v : 'error'
    } catch (err) {
      stats.errors++
      log(
        `[outbound-policy] 策略源 state() 抛错，按 error 处理：${err && err.message ? err.message : err}`,
      )
      return 'error'
    }
  }

  function isReady(policy, state?) {
    const s = state ?? stateOf(policy)
    if (s !== POLICY_READY_STATE) return false
    try {
      if (typeof policy.ready === 'function') return Boolean(policy.ready())
    } catch {
      return false
    }
    return true
  }

  function pickSource() {
    if (activeMode === 'auto') {
      for (const name of ['purpose']) {
        const p = sources.get(name)
        if (p && isReady(p)) return { name, policy: p, state: 'ready', ready: true }
      }

      for (const name of ['purpose']) {
        const p = sources.get(name)
        if (p) return { name, policy: p, state: stateOf(p), ready: false }
      }
      return { name: null, policy: null, state: null, ready: false }
    }
    const p = sources.get(activeMode)
    if (!p) return { name: activeMode, policy: null, state: null, ready: false, missing: true }
    const st = stateOf(p)
    return { name: activeMode, policy: p, state: st, ready: isReady(p, st) }
  }

  function registerPolicySource(policy) {
    try {
      if (!policy || typeof policy !== 'object' || !policy.name) {
        stats.errors++
        return { ok: false, reason: 'invalid-policy' }
      }
      const name = String(policy.name)
      sources.set(name, policy)
      return { ok: true, name }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] 注册策略源失败：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  function unregisterPolicySource(name) {
    try {
      const key = String(name ?? '')
      const had = sources.has(key)

      const dropped = dropPending(
        (it) => it.moduleId === key || it.policySource === key,
        'module-unloaded',
      )
      sources.delete(key)
      if (dropped) saveLedger()
      return { ok: true, removed: had, dropped }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] 注销策略源失败：${err && err.message ? err.message : err}`)
      return { ok: false, reason: 'error' }
    }
  }

  function setActivePolicy(mode) {
    try {
      let m = String(mode ?? '')
        .trim()
        .toLowerCase()
      if (!ACTIVE_MODES.includes(m)) return { ok: false, reason: 'invalid-active' }
      activeMode = m
      return { ok: true, activePolicy: activeMode }
    } catch (err) {
      stats.errors++
      return { ok: false, reason: 'error' }
    }
  }

  function effectiveActiveName() {
    if (activeMode !== 'auto') return sources.has(activeMode) ? activeMode : null
    const picked = pickSource()
    return picked.name && picked.ready ? picked.name : null
  }

  const { admit, commit, release } = createReservations({
    getConfig, log, now, stats, ledger, pickSource, ensureOwnerFresh,
  })

  async function submit(input: SubmitOptions = {}, opts: SubmitHostOptions = {}) {
    try {
      stats.submitted++
      const at = Number.isFinite(input.at) ? Number(input.at) : now()
      const cfg = resolveConfig(getConfig)
      const tier = readTier(cfg)
      if (tier !== 'broker') return { deliveryId: null, state: 'unsupported' }

      ensureOwnerFresh(cfg)
      const moduleId = String(input.moduleId ?? '')
      const itemId = String(input.itemId ?? '')
      const to = normalizeTarget(input.to)
      const channel = String(input.channel ?? channelOf(to))
      const text = input.text === null || input.text === undefined ? '' : String(input.text)
      const link = input.link === null || input.link === undefined ? null : String(input.link)

      const managed = isGovernedTarget(to, cfg)

      if (textBytes(text) > MAX_TEXT_BYTES) return { deliveryId: null, state: 'too-large' }

      const key = idempotentKey(moduleId, itemId, to, channel)
      supersede(key)

      let reserveId: string | undefined
      let policySource: string | undefined
      let deliveryId: string | undefined
      if (managed && opts.hostDelegate !== true) {
        const verdict = admit({
          to,
          moduleId,
          origin: 'module',
          cause: input.cause || { kind: 'background' },
          itemId,
          at,
        })
        if (verdict.action !== 'allow') {
          return { deliveryId: null, state: 'dropped', reason: verdict.reason || 'denied' }
        }

        reserveId = verdict.reserveId
        policySource = verdict.policy
        deliveryId = verdict.deliveryId
      }

      deliveryId ??= makeId('dlv', at)
      putItem({
        deliveryId,
        moduleId,
        itemId,
        to,
        channel,
        text,
        link,
        state: 'pending',
        at,
        updatedAt: at,
        ttl: LEDGER_TTL_MS,
        cause: 'background',
        key,
        managed,
        reserveId,
        policySource,
      })
      sweepExpired()
      trimLedger()
      saveLedger()

      if (deliverer) {
        const done = awaitDeliver(deliveryId)
        return done
      }
      return { deliveryId, state: 'pending' }
    } catch (err) {
      stats.errors++
      log(`[outbound-policy] submit 异常已收敛：${err && err.message ? err.message : err}`)
      return { deliveryId: null, state: 'error' }
    }
  }

  const { awaitDeliver, flushPending } = createDelivery({
    ensureOwnerFresh,
    log,
    currentDeliverer,
    stats,
    saveLedger,
    getItem,
    ledgerArray,
    setState,
    sweepExpired,
    commit,
  })

  function setDeliverer(fn) {
    deliverer = typeof fn === 'function' ? fn : null
    return deliverer !== null
  }

  const { statusOf, ledgerSnapshot, status } = createStatus({
    getConfig,
    log,
    sources,
    currentMode,
    stats,
    items,
    saveLedger,
    getItem,
    ledgerArray,
    sweepExpired,
    trimLedger,
    stateOf,
    pickSource,
    effectiveActiveName,
    ensureOwnerFresh,
  })

  function syncOwner() {
    const cfg = resolveConfig(getConfig)
    return reconcileOwners(cfg, ownerSignature(cfg))
  }

  function reconcileOwners(cfg, signature: string) {
    const changed = dropPending(
      (item) => isGovernedTarget(item.to, cfg) !== (item.managed !== false),
      'owner-changed',
    )
    lastOwner = signature
    if (changed) saveLedger()
    return changed
  }

  function ensureOwnerFresh(cfg = resolveConfig(getConfig)) {
    const signature = ownerSignature(cfg)
    if (signature !== lastOwner) reconcileOwners(cfg, signature)
  }

  function dropModule(moduleId) {
    try {
      const name = String(moduleId ?? '')
      const changed = dropPending((it) => it.moduleId === name, 'module-unloaded')
      if (changed) saveLedger()
      return changed
    } catch (err) {
      stats.errors++
      return 0
    }
  }

  syncOwner()

  function isGoverned(to) {
    try {
      const cfg = resolveConfig(getConfig)
      ensureOwnerFresh(cfg)
      return isGovernedTarget(to, cfg)
    } catch {
      return false
    }
  }

  return {
    registerPolicySource,
    unregisterPolicySource,
    setActivePolicy,
    status,
    isGoverned,

    admit,
    commit,
    release,

    submit,
    statusOf,
    ledgerSnapshot,

    setDeliverer,
    flushPending,

    syncOwner,
    dropModule,
  }
}

export default createOutboundPolicy
