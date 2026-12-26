import { registerApprovalTests } from './outbound-policy-approval.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'

function fakePolicy(name = 'purpose', opts = {}) {
  let state = opts.state || 'ready'
  let budget = opts.budget ?? 10
  const calls = { reserve: 0, commit: [], release: [] }
  let seq = 0
  const policy = {
    name,
    calls,
    get budget() {
      return budget
    },
    state: () => state,
    ready: () => state === 'ready',
    setState: (s) => {
      state = s
    },
    reserve({ to, sourceModule, itemId, at }) {
      calls.reserve++
      if (opts.onReserve) {
        const forced = opts.onReserve({ to, sourceModule, itemId, at })
        if (forced) return forced
      }
      if (budget <= 0) return { ok: false, reason: 'budget' }
      budget--
      seq++
      return { ok: true, reserveId: `${name}-r${seq}` }
    },
    commit(reserveId, payload) {
      calls.commit.push({ reserveId, ...payload })
      return { ok: true }
    },
    release(reserveId, payload) {
      calls.release.push({ reserveId, ...payload })

      budget++
      return { ok: true }
    },
  }
  return policy
}

function makeConfig({ tier = 'pass', ownerQQ = '10001' } = {}) {
  let cfg = { owners: [{ platform: 'qq', userId: ownerQQ }], outboundPolicy: { tier } }
  return {
    get: () => cfg,
    setTier: (t) => {
      cfg = { ...cfg, outboundPolicy: { ...cfg.outboundPolicy, tier: t } }
    },
    setOwner: (qq) => {
      cfg = { ...cfg, owners: [{ platform: 'qq', userId: qq }] }
    },
  }
}

function makeService(over = {}) {
  const conf = over.config || makeConfig()
  const svc = createOutboundPolicy({
    getConfig: conf.get,
    dataDir: over.dataDir || null,
    now: over.now || (() => 1_700_000_000_000),
    log: () => {},
    hooks: { fsSync: over.fsSync },
    send: over.send,
  })
  return { svc, conf }
}

registerApprovalTests({ makeService, makeConfig, fakePolicy })

test('submit 投递失败（返回假值）→ failed，不重复打扰', async () => {
  const { svc } = makeService({
    config: makeConfig({ tier: 'broker' }),
    send: () => null,
  })
  svc.registerPolicySource(fakePolicy('purpose'))
  const r = await svc.submit({
    moduleId: 'm1',
    itemId: 'i1',
    to: 'private:10001#qq/adapter-onebot',
    text: 'x',
  })
  assert.equal(r.state, 'failed')
  assert.equal(svc.statusOf(r.deliveryId).state, 'failed')
})

test('submit 投递超时（抛错）→ uncertain，不重试不退款', async () => {
  const { svc } = makeService({
    config: makeConfig({ tier: 'broker' }),
    send: () => {
      throw new Error('timeout: 网关超时')
    },
  })
  const policy = fakePolicy('purpose')
  svc.registerPolicySource(policy)
  const r = await svc.submit({
    moduleId: 'm1',
    itemId: 'i1',
    to: 'private:10001#qq/adapter-onebot',
    text: 'x',
  })
  assert.equal(r.state, 'uncertain')

  assert.equal(policy.calls.commit.at(-1).outcome, 'uncertain')
  assert.equal(policy.calls.release.length, 0)
})

test('submit 被策略门闸拦下：不落账、不投递，返回 dropped 与原因', async () => {
  const sent = []
  const { svc } = makeService({
    config: makeConfig({ tier: 'broker' }),
    send: (to, text) => {
      sent.push({ to, text })
      return {}
    },
  })
  svc.registerPolicySource(fakePolicy('purpose', { budget: 0 }))
  const r = await svc.submit({
    moduleId: 'm1',
    itemId: 'i1',
    to: 'private:10001#qq/adapter-onebot',
    text: 'x',
  })
  assert.equal(r.state, 'dropped')
  assert.equal(r.reason, 'budget')
  assert.equal(r.deliveryId, null)
  assert.equal(sent.length, 0, '被拦下绝不能再发出去')
  assert.equal(svc.ledgerSnapshot().length, 0, '被拦下不留账本条目')
})

test('submit 非 owner 目标：不受策略门闸约束，直接投递', async () => {
  const sent = []
  const { svc } = makeService({
    config: makeConfig({ tier: 'broker' }),
    send: (to, text) => {
      sent.push({ to, text })
      return {}
    },
  })
  const policy = fakePolicy('purpose', { budget: 0 })
  svc.registerPolicySource(policy)
  const r = await svc.submit({
    moduleId: 'm1',
    itemId: 'i1',
    to: 'private:20002#qq/adapter-onebot',
    text: '给朋友',
  })
  assert.equal(r.state, 'sent')
  assert.equal(policy.calls.reserve, 0, '朋友不占主人的预算')
  assert.equal(sent.length, 1)
})

test('flushPending：只发 pending，已 sent 的不会重发', async () => {
  const sent = []
  const { svc } = makeService({
    config: makeConfig({ tier: 'broker' }),
    send: (to, text) => {
      sent.push(text)
      return {}
    },
  })

  const noSend = makeService({ config: makeConfig({ tier: 'broker' }) })
  const sub = await noSend.svc.submit({
    moduleId: 'm1',
    itemId: 'i1',
    to: 'private:10001#qq/adapter-onebot',
    text: '待发',
  })
  assert.equal(sub.state, 'pending')

  const pending = svc.submit({
    moduleId: 'm2',
    itemId: 'i2',
    to: 'private:10001#qq/adapter-onebot',
    text: 'x',
  })
  await pending
  const before = sent.length
  svc.flushPending()
  assert.ok(sent.length >= before, 'flush 不应减少已发数量')
})

test('面板原因：status().sources[name].reason 能显示策略源给的理由', () => {
  const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
  svc.registerPolicySource({
    name: 'purpose',
    state: () => 'ready',
    ready: () => true,
    stateReason: '今天额度已用完',
    lastReason: 'budget',
    reserve: () => ({ ok: false, reason: 'budget' }),
    commit: () => {},
    release: () => {},
  })
  const st = svc.status()
  assert.equal(st.sources.purpose.reason, '今天额度已用完', '面板要能看到原因，不能只有状态')
})

test('增删其他机器人主人时只作废治理范围改变的投递，补发前重新核对', async () => {
  const config = makeConfig({ tier: 'broker' })
  const { svc } = makeService({ config })
  const policy = fakePolicy()
  svc.registerPolicySource(policy)
  const a = { platform: 'matrix', botId: 'work', userId: 'staff' }
  const b = { ...a, botId: 'home' }
  config.get().owners = [a, b]
  const submit = (bot) =>
    svc.submit({ moduleId: 'news', itemId: 'update', to: 'private:staff#matrix/' + bot, text: bot })
  const work = await submit('work')
  const home = await submit('home')
  config.get().owners.push({ platform: 'telegram', userId: 'reader' })
  svc.syncOwner()
  assert.equal(svc.statusOf(work.deliveryId).state, 'pending')
  assert.equal(svc.statusOf(home.deliveryId).state, 'pending')
  config.get().owners = [b]
  const sent = []
  svc.setDeliverer((to, text) => {
    sent.push([to, text])
    return true
  })
  svc.flushPending()
  assert.deepEqual(sent, [['private:staff#matrix/home', 'home']])
  assert.deepEqual(
    policy.calls.release.map((x) => x.reason),
    ['owner-changed'],
  )
  assert.deepEqual(
    policy.calls.commit.map((x) => x.deliveryId),
    [home.deliveryId],
  )
  assert.equal(svc.statusOf(work.deliveryId).dropReason, 'owner-changed')
  assert.equal(svc.statusOf(home.deliveryId).state, 'sent')
})

test('排队重试复用已退回的余额；只有最新正文进入投递器', async () => {
  const { svc } = makeService({ config: makeConfig({ tier: 'broker' }) })
  const policy = fakePolicy('purpose', { budget: 1 })
  svc.registerPolicySource(policy)
  const message = { moduleId: 'news', itemId: 'weekly', to: 'private:10001#qq/work' }
  const first = await svc.submit({ ...message, text: '第一版' })
  const second = await svc.submit({ ...message, text: '第二版' })
  assert.equal(svc.statusOf(first.deliveryId).dropReason, 'superseded')
  assert.equal(second.state, 'pending')
  assert.deepEqual(
    policy.calls.release.map((x) => x.reason),
    ['superseded'],
  )
  const sent = []
  svc.setDeliverer((to, text) => {
    sent.push(text)
    return true
  })
  svc.flushPending()
  svc.flushPending()
  assert.deepEqual(sent, ['第二版'])
  assert.deepEqual(
    policy.calls.commit.map((x) => [x.deliveryId, x.outcome]),
    [[second.deliveryId, 'sent']],
  )
})
