import { registerReservationsTests } from './proactive-policy-reservations.cases.js'
import { createOutboundRuntime } from '../../packages/app/runtime/outbound.ts'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPurposePolicy, resetSharedBudgets } from '../../src/chat/policy/proactive/index.ts'

const MIN = 60_000
const OWNER = '10000001'

const NOON = new Date(2026, 0, 15, 12, 0, 0, 0).getTime()
const NIGHT = new Date(2026, 0, 15, 3, 0, 0, 0).getTime()

let dirSeq = 0
function freshDir() {
  dirSeq += 1
  return mkdtempSync(join(tmpdir(), `aurabot-policy-${dirSeq}-`))
}

const baseCfg = () => ({
  enabled: true,
  owners: [{ platform: 'qq', userId: OWNER }],
  speakUp: {
    enabled: true,
    awakeFrom: 0,
    awakeTo: 24,
    idleMinutes: 0,
    minIntervalMinutes: 5,
    maxIntervalMinutes: 5,
    maxPerDay: 20,
  },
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
})

function purposePolicy({ cfg = baseCfg(), dir = freshDir(), clock, state, engine, budget } = {}) {
  let t = clock ?? NOON
  const policy = createPurposePolicy({
    getConfig: () => cfg,
    engine,
    state,
    now: () => t,
    dataDir: dir,
    log: { warn() {}, info() {} },
    budget,
  })
  return {
    policy,
    cfg,
    dir,
    at: () => t,
    advance: (ms) => {
      t += ms
    },
  }
}

beforeEach(() => {
  resetSharedBudgets()
})

registerReservationsTests({ purposePolicy, baseCfg, OWNER, NOON, MIN, freshDir, NIGHT })

test('四态与 reasonText: configured / running / ready / error', () => {
  const offCfg = { ...baseCfg(), ext: { purpose: { enabled: false } } }
  const off = purposePolicy({ cfg: offCfg })
  assert.equal(off.policy.state(), 'configured')
  assert.equal(off.policy.ready(), false)
  assert.equal(off.policy.reserve({ at: NOON }).reason, 'quiet')
  assert.equal(off.policy.reasonText('quiet'), '当前不宜开口（未启用 / 不在清醒时段 / 已被禁言）')
  resetSharedBudgets()

  const broken = purposePolicy({
    state: () => {
      throw new Error('bad state')
    },
  })
  assert.equal(broken.policy.state(), 'error')
  assert.equal(broken.policy.reserve({ at: NOON }).reason, 'error')
  assert.match(broken.policy.reasonText('error'), /错误/)
  resetSharedBudgets()

  const ok = purposePolicy({ cfg: baseCfg() })
  assert.equal(ok.policy.state(), 'ready')
  const r = ok.policy.reserve({ to: `private:${OWNER}#qq/adapter-onebot`, at: NOON })
  assert.equal(ok.policy.state(), 'running')
  ok.policy.release(r.reserveId, { reason: 'peek' })
  assert.equal(ok.policy.state(), 'ready')
  for (const reason of ok.policy.reasons()) {
    assert.equal(typeof ok.policy.reasonText(reason), 'string')
  }
})

test('宿主按主人会话预占和恢复额度，同一用户可通过两个机器人同时收件', async (t) => {
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = freshDir()
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
  })
  const cfg = baseCfg()
  cfg.owners = [{ platform: 'matrix', userId: 'staff' }]
  cfg.ext.purpose.speechMaxPerDay = 1
  cfg.outboundPolicy = { tier: 'broker' }
  const sent = []
  const recipients = []
  const engine = {
    state(target) {
      recipients.push(target.botId)
      return {}
    },
    async brokerReview({ text }) {
      return { ok: true, send: true, text }
    },
  }
  const open = () => {
    const rt = createOutboundRuntime({
      getConfig: () => cfg,
      logger: { child: () => ({ info() {}, warn() {} }) },
      hub: {
        deliver(to, text) {
          sent.push([to, text])
          return { failed: 0 }
        },
      },
      use: () => engine,
    })
    rt.wirePolicySources()
    return rt
  }
  const rt = open()
  const send = (runtime, bot) =>
    runtime.outbound.submit({
      to: 'private:staff#matrix/' + bot,
      text: bot,
      moduleId: 'news',
      itemId: bot,
    })
  const work = send(rt, 'work')
  rt.wirePolicySources()
  const home = send(rt, 'home')
  assert.deepEqual(
    (await Promise.all([work, home])).map((r) => r.state),
    ['sent', 'sent'],
  )
  assert.deepEqual(sent, [
    ['private:staff#matrix/work', 'work'],
    ['private:staff#matrix/home', 'home'],
  ])
  assert.deepEqual(new Set(recipients), new Set(['work', 'home']))
  resetSharedBudgets()
  const restart = open()
  assert.equal((await send(restart, 'work')).reason, 'budget')
  assert.equal((await send(restart, 'home')).reason, 'budget')
  assert.equal((await send(restart, 'third')).state, 'sent')
})
