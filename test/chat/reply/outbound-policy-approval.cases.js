import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'

export function registerApprovalTests({ makeService, makeConfig, fakePolicy }) {
  test('pass 档直通：allow 且 managed=false（旧行为兼容）', () => {
    const { svc, conf } = makeService({ config: makeConfig({ tier: 'pass' }) })
    const policy = fakePolicy()
    svc.registerPolicySource(policy)
    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(r.action, 'allow')
    assert.equal(r.managed, false)
    assert.equal(r.reason, 'tier-pass')
    assert.equal(policy.calls.reserve, 0, 'pass 档不应调用策略源 reserve')
    assert.equal(conf.get().outboundPolicy.tier, 'pass')

    assert.equal(svc.status().tier, 'pass')
    assert.equal(svc.status().managed, false)
  })

  test('gate 档有 ready 策略源：allow 带 reserveId，commit 走到策略源', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const policy = fakePolicy()
    svc.registerPolicySource(policy)
    assert.equal(svc.status().managed, true, 'gate + ready 应算纳管')

    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(r.action, 'allow')
    assert.equal(r.managed, true)
    assert.ok(r.reserveId, 'allow 应带 reserveId')
    assert.equal(policy.calls.reserve, 1)
    assert.equal(policy.budget, 9, 'reserve 应扣掉一份预算')

    const c = svc.commit(r.reserveId, { deliveryId: r.deliveryId, outcome: 'sent' })
    assert.equal(c.ok, true)
    assert.equal(policy.calls.commit.length, 1)
    assert.equal(policy.calls.commit[0].reserveId, r.reserveId)
    assert.equal(policy.calls.commit[0].outcome, 'sent')
    assert.equal(policy.calls.release.length, 0, 'sent 不应 release')

    assert.equal(svc.commit(r.reserveId, { outcome: 'sent' }).reason, 'settled')
    assert.equal(svc.release(r.reserveId, { reason: 'x' }).reason, 'settled')
  })

  test('gate 档策略源非 ready：deny 且 reason=policy-error，绝不静默 pass', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const policy = fakePolicy('purpose', { state: 'error' })
    svc.registerPolicySource(policy)
    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(r.action, 'deny')
    assert.equal(r.reason, 'policy-error')
    assert.equal(policy.calls.reserve, 0, '非 ready 不应 reserve')
    assert.equal(svc.status().sources.purpose.state, 'error')

    policy.setState('configured')
    assert.equal(svc.admit({ to: 'private:10001#qq/adapter-onebot' }).reason, 'policy-error')
    policy.setState('running')
    assert.equal(svc.admit({ to: 'private:10001#qq/adapter-onebot' }).reason, 'policy-error')
  })

  test('gate 档完全没有策略源：allow 且 managed=false（面板明示尚未纳管）', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(r.action, 'allow')
    assert.equal(r.managed, false)
    assert.equal(r.reason, 'no-policy-source')
    const st = svc.status()
    assert.equal(st.managed, false)
    assert.deepEqual(st.sources, {})
  })

  test('delegation 因果：直接 allow，broker 档也不 defer', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'broker' }) })
    const policy = fakePolicy('purpose', { budget: 0 })
    svc.registerPolicySource(policy)
    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'task-9',
      cause: { kind: 'delegation', taskId: 'task-9' },
      allowDefer: true,
    })
    assert.equal(r.action, 'allow')
    assert.equal(r.cause, 'delegation')
    assert.equal(r.managed, false)
    assert.equal(policy.calls.reserve, 0, 'delegation 不占预算、不过策略源')
    assert.equal(svc.ledgerSnapshot().length, 0, 'delegation 不入账排队')
  })

  test('非 owner 私聊目标：allow，不治理（策略源未被调用）', () => {
    const { svc } = makeService({
      config: makeConfig({ tier: 'broker', owners: [{ platform: 'qq', userId: '10001' }] }),
    })
    const policy = fakePolicy()
    svc.registerPolicySource(policy)

    const other = svc.admit({
      to: 'private:20002#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(other.action, 'allow')
    assert.equal(other.managed, false)
    assert.equal(other.reason, 'out-of-scope')

    const group = svc.admit({ to: 'group:123456#qq/adapter-onebot', moduleId: 'm1', itemId: 'i2' })
    assert.equal(group.action, 'allow')
    assert.equal(group.managed, false)

    assert.equal(policy.calls.reserve, 0, '治理范围外不应 reserve')
    const messy = svc.admit({
      to: ' private: 10001#qq/adapter-onebot ',
      moduleId: 'm1',
      itemId: 'i3',
      cause: { kind: 'background' },
    })
    assert.equal(messy.managed, true, '规范化后应命中 owner')
    assert.equal(policy.calls.reserve, 1)
  })

  test('并发 reserve：预算只剩一份时第二个被 budget 拒绝', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const policy = fakePolicy('purpose', { budget: 1 })
    svc.registerPolicySource(policy)

    const a = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'a',
      cause: { kind: 'background' },
    })
    const b = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'b',
      cause: { kind: 'background' },
    })
    assert.equal(a.action, 'allow')
    assert.equal(b.action, 'deny')
    assert.equal(b.reason, 'budget')

    const c = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'c',
      cause: { kind: 'background' },
    })
    assert.equal(c.action, 'deny')
    assert.equal(policy.budget, 0)
  })

  test('同源合并：同幂等键的旧 pending 置 dropped(superseded)', async () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'broker' }) })
    const first = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      channel: 'qq',
      text: '第一条',
    })
    assert.equal(first.deliveryId !== null, true)

    const second = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      channel: 'qq',
      text: '第二条',
    })
    assert.equal(second.deliveryId !== null, true)
    assert.notEqual(second.deliveryId, first.deliveryId, '新条目应有新的 deliveryId')

    assert.equal(svc.statusOf(first.deliveryId).state, 'dropped')
    assert.equal(svc.statusOf(second.deliveryId).state, 'pending')

    const third = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      channel: 'panel',
      text: '第三条',
    })
    assert.equal(svc.statusOf(second.deliveryId).state, 'pending', '不同 channel 不应被合并')
    assert.equal(svc.statusOf(third.deliveryId).state, 'pending')
  })

  test('ownerQQ 变更：旧主人的 pending 全部作废 dropped', async () => {
    const conf = makeConfig({ tier: 'broker', owners: [{ platform: 'qq', userId: '10001' }] })
    const { svc } = makeService({ config: conf })
    const a = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: 'hi',
    })
    assert.equal(svc.statusOf(a.deliveryId).state, 'pending')

    conf.setOwner('30003')
    svc.status()
    assert.equal(svc.statusOf(a.deliveryId).state, 'dropped')
    assert.equal(svc.statusOf(a.deliveryId).dropReason, 'owner-changed')
  })

  test('commit(uncertain)：策略源收到 uncertain，宿主不退款（不调 release）', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const policy = fakePolicy('purpose', { budget: 5 })
    svc.registerPolicySource(policy)

    const r = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      moduleId: 'm1',
      itemId: 'i1',
      cause: { kind: 'background' },
    })
    assert.equal(r.action, 'allow')
    assert.equal(policy.budget, 4)

    const c = svc.commit(r.reserveId, { deliveryId: r.deliveryId, outcome: 'uncertain' })
    assert.equal(c.ok, true)
    assert.equal(c.outcome, 'uncertain')
    assert.equal(policy.calls.commit.at(-1).outcome, 'uncertain')
    assert.equal(policy.calls.release.length, 0, 'uncertain 绝不 release（不退款）')
    assert.equal(policy.budget, 4, '额度不回滚')

    assert.equal(svc.release(r.reserveId, { reason: 'retry' }).reason, 'settled')
    assert.equal(policy.budget, 4)
  })

  test('账本落盘到 dataDir，重建实例后能读回', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aurabot-outbound-'))
    const conf = makeConfig({ tier: 'broker' })
    const a = makeService({ config: conf, dataDir: dir })
    const sub = await a.svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: '落盘',
    })
    assert.ok(sub.deliveryId)

    const b = makeService({ config: conf, dataDir: dir })
    const back = b.svc.statusOf(sub.deliveryId)
    assert.equal(back.state, 'pending')
    assert.equal(back.moduleId, 'm1')
    assert.equal(b.svc.status().ledger.pending, 1)
  })

  test('TTL 24h 到期：pending 置 expired', async () => {
    let t = 1_700_000_000_000
    const conf = makeConfig({ tier: 'broker' })
    const svc = createOutboundPolicy({ getConfig: conf.get, now: () => t, log: () => {} })
    const sub = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: 'x',
    })
    assert.equal(svc.statusOf(sub.deliveryId).state, 'pending')
    t += 24 * 60 * 60 * 1000 + 1
    assert.equal(svc.ledgerSnapshot().find((it) => it.deliveryId === sub.deliveryId).state, 'expired')
  })

  test('单条文本超 8KB：submit 拒绝落账但不抛错', async () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'broker' }) })
    const big = 'x'.repeat(8 * 1024 + 1)
    const r = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: big,
    })
    assert.equal(r.deliveryId, null)
    assert.equal(r.state, 'too-large')
    assert.equal(svc.ledgerSnapshot().length, 0)
  })

  test('submit 在非 broker 档返回 unsupported（不抛错，便于模块降级）', async () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    const r = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: 'x',
    })
    assert.equal(r.deliveryId, null)
    assert.equal(r.state, 'unsupported')
  })

  test('账本上限 200 条：超限按最老优先清理', async () => {
    let t = 1_700_000_000_000
    const conf = makeConfig({ tier: 'broker' })
    const svc = createOutboundPolicy({ getConfig: conf.get, now: () => t, log: () => {} })
    for (let i = 0; i < 205; i++) {
      t += 1
      await svc.submit({
        moduleId: 'm',
        itemId: `i${i}`,
        to: 'private:10001#qq/adapter-onebot',
        text: 'x',
      })
    }
    assert.ok(svc.ledgerSnapshot().length <= 200, '上限应生效')
  })

  test('策略源抛错不外溢：reserve 抛错 → deny(policy-error)', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => {
        throw new Error('boom')
      },
      commit: () => {},
      release: () => {},
    })
    const r = svc.admit({ to: 'private:10001#qq/adapter-onebot' })
    assert.equal(r.action, 'deny')
    assert.equal(r.reason, 'policy-error')
  })

  test('registerPolicySource 幂等：同 name 覆盖；unregister 后回到未纳管', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    svc.registerPolicySource(fakePolicy('purpose'))
    assert.equal(svc.status().managed, true)
    svc.registerPolicySource(fakePolicy('purpose', { state: 'error' }))
    assert.equal(svc.status().sources.purpose.state, 'error', '同 name 应覆盖')
    assert.equal(svc.unregisterPolicySource('purpose').removed, true)
    assert.equal(svc.status().managed, false)
    assert.equal(svc.admit({ to: 'private:10001#qq/adapter-onebot' }).reason, 'no-policy-source')
  })

  test('setActivePolicy：显式选中未注册源 → deny 而非悄悄放行', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    assert.equal(svc.setActivePolicy('speakup').ok, false)
    assert.equal(svc.setActivePolicy('purpose').ok, true)

    const r = svc.admit({ to: 'private:10001#qq/adapter-onebot' })
    assert.equal(r.action, 'deny')
    assert.equal(r.reason, 'policy-error')

    svc.registerPolicySource(fakePolicy('purpose'))
    svc.setActivePolicy('auto')
    assert.equal(svc.admit({ to: 'private:10001#qq/adapter-onebot' }).action, 'allow')
    assert.equal(svc.status().activePolicy, 'purpose')
    assert.equal(svc.setActivePolicy('nope').ok, false)
  })

  test('reply 因果：chatId 与 to 不符按 background 保守处理', () => {
    const { svc } = makeService({ config: makeConfig({ tier: 'gate' }) })
    svc.registerPolicySource(fakePolicy())
    const ok = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      cause: { kind: 'reply', chatId: 'private:10001#qq/adapter-onebot' },
    })
    assert.equal(ok.cause, 'reply')
    const forged = svc.admit({
      to: 'private:10001#qq/adapter-onebot',
      cause: { kind: 'reply', chatId: 'private:99999#qq/adapter-onebot' },
    })
    assert.equal(forged.cause, 'background', '伪造 reply 降级为 background')
    assert.equal(svc.admit({ to: 'private:10001#qq/adapter-onebot' }).cause, 'background')
  })

  test('submit 注入投递器后自己发出：返回 sent，模块不必管投递', async () => {
    const sent = []
    const { svc } = makeService({
      config: makeConfig({ tier: 'broker' }),
      send: (to, text) => {
        sent.push({ to, text })
        return { message_id: 'm1' }
      },
    })
    svc.registerPolicySource(fakePolicy('purpose'))
    const r = await svc.submit({
      moduleId: 'm1',
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: '你好',
    })
    assert.equal(r.state, 'sent')
    assert.equal(sent.length, 1, '应真的投递一次')
    assert.equal(sent[0].text, '你好')
    assert.equal(svc.statusOf(r.deliveryId).state, 'sent')
  })
}
