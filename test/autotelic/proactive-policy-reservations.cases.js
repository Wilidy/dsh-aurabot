import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSharedBudget, resetSharedBudgets } from '../../src/chat/policy/proactive/index.ts'

export function registerReservationsTests({ purposePolicy, baseCfg, OWNER, NOON, MIN, freshDir, NIGHT }) {
  test('purpose: reserve→commit 占用逻辑发言额度；reserve→release 不占', () => {
    const { policy, advance } = purposePolicy({ cfg: baseCfg() })
    assert.equal(policy.name, 'purpose')
    assert.equal(policy.state(), 'ready')
    assert.equal(policy.ready(), true)

    const r1 = policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, itemId: 'i-1', at: NOON })
    assert.equal(r1.ok, true, JSON.stringify(r1))
    assert.equal(typeof r1.reserveId, 'string')

    assert.equal(typeof r1.then, 'undefined')

    assert.equal(policy.state(), 'running')

    const c1 = policy.commit(r1.reserveId, { deliveryId: 'd-1', outcome: 'sent' })
    assert.equal(c1.ok, true)
    assert.equal(c1.speechCount, 1)
    assert.equal(policy.snapshot().speechCount, 1)
    assert.equal(policy.snapshot().budget.used, 1)
    assert.equal(policy.state(), 'ready')

    advance(6 * MIN)
    const r2 = policy.reserve({
      to: `private:${OWNER}#qq/adapter-onebot`,
      itemId: 'i-2',
      at: NOON + 6 * MIN,
    })
    assert.equal(r2.ok, true, JSON.stringify(r2))
    const rel = policy.release(r2.reserveId, { reason: 'net-error' })
    assert.equal(rel.ok, true)
    const snap = policy.snapshot()
    assert.equal(snap.speechCount, 1, 'release 不占逻辑发言额度')
    assert.equal(snap.budget.used, 1, '释放只退预占，不计占用')
    assert.equal(snap.pending.length, 0)
  })

  test('purpose: 生成尝试额度（沉默/失败也计入）与逻辑发言额度分开计', () => {
    const dirA = freshDir()
    const a = purposePolicy({
      dir: dirA,
      cfg: {
        ...baseCfg(),
        ext: {
          purpose: {
            enabled: true,
            awakeFrom: 0,
            awakeTo: 24,
            maxPerDay: 2,
            minIntervalMinutes: 5,
            maxIntervalMinutes: 5,
          },
        },
      },
    })
    a.policy.noteAttempt({ at: NOON })
    a.policy.noteAttempt({ at: NOON + 1000 })
    const blocked = a.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON + 2000 })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.reason, 'budget')
    assert.equal(blocked.detail, 'attempt-budget')
    assert.equal(a.policy.snapshot().speechCount, 0, 'attempt 记账不占用逻辑发言额度')

    resetSharedBudgets()
    const b = purposePolicy({
      cfg: {
        ...baseCfg(),
        ext: {
          purpose: {
            enabled: true,
            awakeFrom: 0,
            awakeTo: 24,
            maxPerDay: 4,
            speechMaxPerDay: 1,
            minIntervalMinutes: 5,
            maxIntervalMinutes: 5,
          },
        },
      },
    })
    const r = b.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON })
    assert.equal(r.ok, true, JSON.stringify(r))
    b.policy.commit(r.reserveId, { outcome: 'sent' })
    assert.equal(
      b.policy.snapshot().attemptCount,
      0,
      'commit 不记生成尝试额度（那是 noteAttempt 的事）',
    )
    assert.equal(b.policy.snapshot().speechCount, 1)
    const again = b.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON + 60 * MIN })
    assert.equal(again.ok, false)
    assert.equal(again.reason, 'budget')
    assert.equal(again.detail, 'speech-budget')

    resetSharedBudgets()
    const c = purposePolicy({
      cfg: {
        ...baseCfg(),
        ext: {
          purpose: {
            enabled: true,
            awakeFrom: 0,
            awakeTo: 24,
            maxPerDay: 4,
            minIntervalMinutes: 5,
            maxIntervalMinutes: 5,
          },
        },
      },
    })
    c.policy.noteAttempt({ at: NOON })
    const rf = c.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON + 1000 })
    assert.equal(rf.ok, true, JSON.stringify(rf))
    const cf = c.policy.commit(rf.reserveId, { outcome: 'failed' })
    assert.equal(cf.ok, true)
    assert.equal(cf.refund, true)
    const snapF = c.policy.snapshot()
    assert.equal(snapF.speechCount, 0, 'failed 退逻辑发言额度')
    assert.equal(snapF.attemptCount, 1, 'failed 不退生成尝试额度')
    assert.equal(snapF.budget.used, 0)
  })

  test('共享预算: 同 owner 同 dataDir 的两个实例抢最后一个额度，只有一个 ok', () => {
    const dir = freshDir()
    const cfg = {
      ...baseCfg(),

      ext: {
        purpose: {
          enabled: true,
          awakeFrom: 0,
          awakeTo: 24,
          maxPerDay: 4,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
        },
        outboundPolicy: { sharedDailyMax: 1 },
      },
    }
    const p = purposePolicy({ cfg, dir })
    const s = purposePolicy({ cfg, dir })

    assert.equal(p.policy.budget, s.policy.budget)

    const pr = p.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, itemId: 'p-1', at: NOON })
    assert.equal(pr.ok, true, JSON.stringify(pr))
    assert.equal(p.policy.state(), 'running')

    const sr = s.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, itemId: 's-1', at: NOON })
    assert.equal(sr.ok, false, '同一时刻只允许一个逻辑发言获授权')
    assert.equal(sr.reason, 'budget', '抢最后一个额度失败应报 budget')

    assert.equal(s.policy.snapshot().pending.length, 0)
    assert.equal(s.policy.state(), 'ready')

    const pc = p.policy.commit(pr.reserveId, { outcome: 'sent' })
    assert.equal(pc.ok, true)
    assert.equal(pc.shared.used, 1)
    const later = p.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON + 60 * MIN })
    assert.equal(later.ok, false)
    assert.equal(later.reason, 'budget', '额度用尽后同源也拿不到')
    assert.equal(later.detail, 'shared:1/1')
  })

  test('共享预算: 没给 dataDir 时退化为内存，不碰磁盘、且同 owner 仍唯一', () => {
    const b1 = createSharedBudget({ room: 'private:staff#matrix/work' })
    const b2 = createSharedBudget({ room: 'private:staff#matrix/work' })
    assert.equal(b1, b2)
    assert.equal(b1.snapshot().file, '')
    assert.equal(b1.tryAcquire({ reserveId: 'x', source: 'purpose', at: NOON }).ok, true)
    const second = b1.tryAcquire({ reserveId: 'y', source: 'purpose-2', at: NOON })
    assert.equal(second.ok, false)
    assert.equal(second.reason, 'busy', '额度未设上限时并发仍只允许一个在途')
    assert.equal(b1.settle('x', { refund: false, at: NOON }).ok, true)
    assert.equal(b1.snapshot().used, 1)
  })

  test('一次逻辑发言的多条气泡不重复扣额度（同 reserveId 只结算一次）', () => {
    const { policy, advance } = purposePolicy({ cfg: baseCfg() })
    const r = policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, itemId: 'multi', at: NOON })
    assert.equal(r.ok, true, JSON.stringify(r))

    const first = policy.commit(r.reserveId, { deliveryId: 'd-1', outcome: 'sent' })
    assert.equal(first.ok, true)
    assert.equal(first.speechCount, 1)
    assert.equal(first.shared.used, 1)

    advance(1000)
    const second = policy.commit(r.reserveId, { deliveryId: 'd-2', outcome: 'sent' })
    assert.equal(second.ok, false)
    assert.equal(second.reason, 'settled')
    const third = policy.commit(r.reserveId, { deliveryId: 'd-3', outcome: 'queued' })
    assert.equal(third.ok, false)
    assert.equal(third.reason, 'settled')

    const snap = policy.snapshot()
    assert.equal(snap.speechCount, 1, '多条气泡只扣一次')
    assert.equal(snap.budget.used, 1)
  })

  test('重复 commit / release → {ok:false, reason:"settled"}，不抛错', () => {
    const { policy, advance } = purposePolicy({ cfg: baseCfg() })

    const r1 = policy.reserve({ at: NOON })
    assert.equal(r1.ok, true)
    assert.equal(policy.commit(r1.reserveId, { outcome: 'sent' }).ok, true)
    advance(1000)
    const dupCommit = policy.commit(r1.reserveId, { outcome: 'sent' })
    assert.deepEqual({ ok: dupCommit.ok, reason: dupCommit.reason }, { ok: false, reason: 'settled' })
    const dupRelease = policy.release(r1.reserveId, { reason: 'late' })
    assert.deepEqual(
      { ok: dupRelease.ok, reason: dupRelease.reason },
      { ok: false, reason: 'settled' },
    )

    assert.doesNotThrow(() => policy.commit('nope', { outcome: 'sent' }))
    assert.equal(policy.release('nope', {}).reason, 'settled')

    advance(6 * MIN)
    const r2 = policy.reserve({ at: NOON + 6 * MIN })
    assert.equal(r2.ok, true, JSON.stringify(r2))
    assert.equal(policy.release(r2.reserveId, { reason: 'cancel' }).ok, true)
    assert.equal(policy.commit(r2.reserveId, { outcome: 'sent' }).reason, 'settled')
    assert.equal(policy.snapshot().speechCount, 1)
    assert.equal(policy.reasonText('settled'), '这次预占已经结算过了')
  })

  test('uncertain 不退款', () => {
    const p = purposePolicy({ cfg: baseCfg() })
    const pr = p.policy.reserve({ at: NOON })
    assert.equal(pr.ok, true, JSON.stringify(pr))
    const pc = p.policy.commit(pr.reserveId, { outcome: 'uncertain' })
    assert.equal(pc.ok, true)
    assert.equal(pc.refund, false, 'uncertain 不退款')
    const pSnap = p.policy.snapshot()
    assert.equal(pSnap.speechCount, 1)
    assert.equal(pSnap.budget.used, 1)
  })

  test('重启恢复: 新实例读回持久状态后逻辑发言额度不被重复授予', () => {
    const dir = freshDir()
    const cfg = {
      ...baseCfg(),
      ext: {
        purpose: {
          enabled: true,
          awakeFrom: 0,
          awakeTo: 24,
          maxPerDay: 4,
          speechMaxPerDay: 1,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
        },
      },
    }
    const first = purposePolicy({ cfg, dir })
    const r = first.policy.reserve({
      to: `private:${OWNER}#qq/adapter-onebot`,
      itemId: 'once',
      at: NOON,
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    first.policy.commit(r.reserveId, { outcome: 'sent' })
    assert.equal(first.policy.snapshot().speechCount, 1)

    resetSharedBudgets()
    const second = purposePolicy({ cfg, dir, clock: NOON + 60 * MIN })
    const snap = second.policy.snapshot()
    assert.equal(snap.speechCount, 1, '逻辑发言额度从磁盘恢复')
    assert.equal(snap.budget.used, 1, '共享域已用额度也恢复')
    const again = second.policy.reserve({
      to: `private:${OWNER}#qq/adapter-onebot`,
      at: NOON + 60 * MIN,
    })
    assert.equal(again.ok, false, '重启后不能重复授予已经用掉的额度')
    assert.equal(again.reason, 'budget')
    assert.equal(again.detail, 'speech-budget')

    resetSharedBudgets()
    const dir2 = freshDir()
    const attemptCfg = {
      ...baseCfg(),
      ext: {
        purpose: {
          enabled: true,
          awakeFrom: 0,
          awakeTo: 24,
          maxPerDay: 1,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
        },
      },
    }
    const a1 = purposePolicy({ cfg: attemptCfg, dir: dir2 })
    a1.policy.noteAttempt({ at: NOON })
    resetSharedBudgets()
    const a2 = purposePolicy({ cfg: attemptCfg, dir: dir2, clock: NOON + 60 * MIN })
    assert.equal(a2.policy.snapshot().attemptCount, 1)
    const aRes = a2.policy.reserve({ at: NOON + 60 * MIN })
    assert.equal(aRes.ok, false)
    assert.equal(aRes.detail, 'attempt-budget')
    resetSharedBudgets()
  })

  test('代发审查预占（reserveReview）：不占额度、不看排程、在途串行', () => {
    const cfgA = {
      ...baseCfg(),
      ext: {
        purpose: {
          enabled: true,
          awakeFrom: 0,
          awakeTo: 24,
          maxPerDay: 4,
          speechMaxPerDay: 1,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
        },
      },
    }
    const a = purposePolicy({ cfg: cfgA })
    const r1 = a.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, itemId: 'own', at: NOON })
    assert.equal(r1.ok, true, JSON.stringify(r1))
    a.policy.commit(r1.reserveId, { outcome: 'sent' })
    const s1 = a.policy.snapshot()
    assert.equal(s1.speechCount, 1)
    assert.ok(s1.nextFireAt > NOON, '前置：引擎排程被重排到未来')
    const blocked = a.policy.reserve({
      to: `private:${OWNER}#qq/adapter-onebot`,
      itemId: 'own-2',
      at: NOON + 60 * 1000,
    })
    assert.equal(blocked.ok, false, '前置：普通 reserve 此时被 speechMax 拦')
    assert.equal(blocked.reason, 'budget')

    const rev = a.policy.reserveReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      itemId: 'mod-1',
      at: NOON + 61 * 1000,
    })
    assert.equal(rev.ok, true, JSON.stringify(rev))
    assert.equal(rev.role, 'review')
    const snapA = a.policy.snapshot()
    assert.equal(snapA.attemptCount, s1.attemptCount, '审查不占生成尝试额度')
    assert.equal(snapA.speechCount, s1.speechCount, '审查不占逻辑发言额度')
    assert.equal(snapA.nextFireAt, s1.nextFireAt, '审查不动引擎排程')

    const second = a.policy.reserveReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      itemId: 'mod-2',
      at: NOON + 62 * 1000,
    })
    assert.equal(second.ok, false)
    assert.equal(second.reason, 'busy')

    a.policy.commit(rev.reserveId, { outcome: 'sent' }, 'review')
    const snapB = a.policy.snapshot()
    assert.equal(snapB.speechCount, s1.speechCount, 'review 结算不占逻辑发言额度')
    assert.equal(snapB.nextFireAt, s1.nextFireAt, 'review 结算不重排排程')
    assert.equal(snapB.pending.length, 0)
  })

  test('代发审查预占：引擎没开 → quiet；非主人私聊 → 拒（朋友走各自的额度）', () => {
    const off = purposePolicy({ cfg: { ...baseCfg(), ext: { purpose: { enabled: false } } } })
    const r = off.policy.reserveReview({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'quiet')
    resetSharedBudgets()

    const p = purposePolicy()
    const friend = p.policy.reserveReview({ to: `private:20000009`, at: NOON })
    assert.equal(friend.ok, false, '朋友不归主人这套审查管')
  })

  test('代发审查预占：安静时段照常过目（深夜收到也由引擎看完再决断，不按排程拦）', () => {
    const cfg = {
      ...baseCfg(),
      ext: {
        purpose: {
          enabled: true,
          awakeFrom: 8,
          awakeTo: 23,
          maxPerDay: 4,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
        },
      },
    }
    const p = purposePolicy({ cfg, clock: NIGHT })

    const own = p.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NIGHT })
    assert.equal(own.ok, false)
    assert.equal(own.detail, 'asleep')

    const r = p.policy.reserveReview({ to: `private:${OWNER}#qq/adapter-onebot`, at: NIGHT })
    assert.equal(r.ok, true, JSON.stringify(r))
  })
}
