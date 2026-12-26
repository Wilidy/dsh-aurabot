import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'
import { scopeCoreForModule } from '../../../src/core/module/index.ts'

export function registerScopeTests({ makeHub, makeScopedCore }, fixture) {
  test('scopedHub：模块经 sendText 发送时身份是宿主绑定的 moduleId', async (t) => {
    const { hub, sent } = makeHub(t)
    const seen = []
    hub.setOutboundGuard((ask) => {
      seen.push(ask)
      return { action: 'allow' }
    })
    const core = makeScopedCore(hub)
    const scoped = scopeCoreForModule(core, 'phone')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '手机逛逛')
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
    assert.equal(seen.length, 1, '只有 hub 门闸判了一次（包装层未注入服务时不额外判）')
    assert.equal(seen[0].sourceModule, 'phone', 'moduleId 由宿主包装层绑定')
  })

  test('scopedHub：注入服务后 gate 档被策略拒绝 → 返回 null 且不发', async (t) => {
    const { hub, sent } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const reserveCalls = []
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: ({ sourceModule }) => {
        reserveCalls.push(sourceModule)
        return { ok: false, reason: 'budget' }
      },
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })

    hub.setOutboundGuard((ask) => {
      const v = svc.admit({ to: ask.chatId, moduleId: ask.sourceModule, origin: 'module' })
      return v.action === 'deny'
        ? v
        : { ...v, settle: (o) => v.reserveId && svc.commit(v.reserveId, { outcome: o }) }
    })
    const core = makeScopedCore(hub, svc)
    const scoped = scopeCoreForModule(core, 'douyin')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '抖音日报')
    assert.equal(r, null, '被拦必须返回 null（旧真值语义）')
    assert.equal(sent.length, 0, '被拦的消息不能发出去')
    assert.deepEqual(reserveCalls, ['douyin'], '策略源看到的是宿主绑定的 moduleId')
  })

  test('scopedHub：模块在参数里伪造 moduleId/sourceModule 无效（身份不可伪造）', async (t) => {
    const { hub } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const reserveCalls = []
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: ({ sourceModule }) => {
        reserveCalls.push(sourceModule)
        return { ok: true, reserveId: 'r' }
      },
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const core = makeScopedCore(hub, svc)
    const scoped = scopeCoreForModule(core, 'real-module')
    await scoped.hub.sendText(
      'private:10001#qq/adapter-onebot',
      'hi',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'fake', moduleId: 'fake' },
    )
    assert.deepEqual(reserveCalls, ['real-module'], '参里的 sourceModule 覆盖不了宿主绑定的身份')
  })

  test('scopedHub：pass 档（默认未配置）时模块发送照旧', async (t) => {
    const { hub, sent } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({ owners: [{ platform: 'qq', userId: '10001' }] }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    hub.setOutboundGuard((ask) => {
      const v = svc.admit({ to: ask.chatId, moduleId: ask.sourceModule, origin: 'module' })
      return v.action === 'deny' ? v : { ...v, settle: () => {} }
    })
    const scoped = scopeCoreForModule(makeScopedCore(hub, svc), 'm')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '旧行为')
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
  })

  test('scopedHub：未注入 core.outbound 时完全不额外判定（惰性）', async (t) => {
    const { hub, sent } = makeHub(t)
    let guardCalls = 0
    hub.setOutboundGuard(() => {
      guardCalls++
      return { action: 'allow' }
    })
    const scoped = scopeCoreForModule(makeScopedCore(hub), 'm')
    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', 'x')
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
    assert.equal(guardCalls, 1, '只有 hub 的第二道保险判一次，包装层不加判定')
  })

  test('deliver 默认（不传 enginePolicy）：行为与改造前一致', async (t) => {
    const { hub, sent } = makeHub(t)
    const r = await hub.deliver('private:10001#qq/adapter-onebot', '普通回复')
    assert.equal(sent.length, 1)
    assert.equal(r?.failed ?? 0, 0)
  })

  test('deliver 传 enginePolicy：策略源拒绝时不发；放行时发出并 commit(sent)', async (t) => {
    const { hub, sent } = makeHub(t)
    const commits = []
    const deny = {
      reserve: () => ({ ok: false, reason: 'budget' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    }
    const allow = {
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: (id, p) => {
        commits.push({ id, ...p })
        return { ok: true }
      },
    }

    const denied = await hub.deliver('private:10001#qq/adapter-onebot', '被拒的引擎消息', {
      enginePolicy: deny,
    })
    assert.equal(denied, undefined, '被拒时与 silent 同口径（undefined）')
    assert.equal(sent.length, 0)

    const ok = await hub.deliver('private:10001#qq/adapter-onebot', '放行的引擎消息', {
      enginePolicy: allow,
    })
    assert.equal(sent.length, 1, '放行后真的发出去')
    assert.ok(ok, 'deliver 返回值保持原样')
    assert.deepEqual(commits, [{ id: 'r1', outcome: 'sent' }])
  })

  test('deliver 的 enginePolicy 走『不指定』以外的分支时仍受总开关约束', async (t) => {
    const { hub, sent } = makeHub(t, { config: { enabled: false } })
    let committed = null
    const policy = {
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: (id, p) => {
        committed = p.outcome
        return { ok: true }
      },
    }
    await hub.deliver('private:10001#qq/adapter-onebot', '总开关关着', { enginePolicy: policy })
    assert.equal(sent.length, 0, '总开关关着不能发')
    assert.equal(committed, 'failed', '没发出去要按 failed 结算（策略源据此退款）')
  })

  test('api.proactive：宿主未注入服务时 available=false，submit 返回 unsupported 且不抛', async (t) => {
    const { api } = await fixture.startProbeModule(t, {})
    assert.equal(api.proactive.available, false)
    let out
    assert.doesNotThrow(() => {
      out = api.proactive.submit({ itemId: 'i1', to: 'private:10001#qq/adapter-onebot', text: 'x' })
    })
    assert.deepEqual(out, { deliveryId: null, state: 'unsupported' })
    assert.equal(api.proactive.statusOf('dlv_x'), null)
  })

  test('api.proactive：注入服务后 submit 带上宿主绑定的 moduleId，非 broker 档即 unsupported', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const submitted = []
    const spy = {
      submit: (input) => {
        submitted.push(input)
        return svc.submit(input)
      },
      statusOf: (id) => svc.statusOf(id),
    }
    const { api } = await fixture.startProbeModule(t, { outbound: spy })
    assert.equal(api.proactive.available, true)
    const r = await api.proactive.submit({
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: 'x',
      moduleId: 'fake',
    })
    assert.deepEqual(r, { deliveryId: null, state: 'unsupported' }, 'gate 档不开放 api.proactive')
    assert.equal(submitted[0].moduleId, 'probe-mod', 'moduleId 由宿主绑定，模块伪造无效')

    const broker = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const brokerSpy = { submit: (i) => broker.submit(i), statusOf: (i) => broker.statusOf(i) }
    const second = await fixture.startProbeModule(t, { outbound: brokerSpy }, 'probe2')
    const sub = await second.api.proactive.submit({
      itemId: 'i1',
      to: 'private:10001#qq/adapter-onebot',
      text: 'active',
    })
    assert.equal(sub.state, 'pending')
    assert.ok(sub.deliveryId)
    assert.equal(second.api.proactive.statusOf(sub.deliveryId).state, 'pending')
  })

  test('api.sendText：gate 档策略拒绝时返回 null，放行时发出并按结果结算', async (t) => {
    const denied = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const denials = []
    denied.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: ({ sourceModule }) => {
        denials.push(sourceModule)
        return { ok: false, reason: 'budget' }
      },
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const first = await fixture.startProbeModule(t, { outbound: denied }, 'probe-deny')
    assert.equal(first.api.sendText('private:10001#qq/adapter-onebot', '被拦的私聊'), null)
    assert.deepEqual(denials, ['probe-deny'], '身份由宿主绑定')

    const allowed = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'gate' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const outcomes = []
    allowed.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: (id, p) => {
        outcomes.push(p.outcome)
        return { ok: true }
      },
      release: () => ({ ok: true }),
    })
    const second = await fixture.startProbeModule(t, { outbound: allowed }, 'probe-ok')
    assert.deepEqual(second.api.sendText('private:10001#qq/adapter-onebot', '放行的私聊'), {
      message_id: 1,
    })
    assert.equal(second.sends.length, 1, '真的调到 hub')
    assert.deepEqual(outcomes, ['sent'], '发出去要按 sent 结算（不退额度）')
  })

  test('api.sendText：默认未配置（pass 档）时行为完全不变', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({ owners: [{ platform: 'qq', userId: '10001' }] }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    const { api, sends } = await fixture.startProbeModule(t, { outbound: svc }, 'probe-pass')
    assert.deepEqual(api.sendText('private:10001#qq/adapter-onebot', '旧行为'), { message_id: 1 })
    assert.equal(sends.length, 1)
  })

  test('broker 档：模块发主人纯文本改走宿主代发（scopedHub 路径，引擎决断入口）', async (t) => {
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        ext: { outboundPolicy: { tier: 'broker' } },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    let seq = 0
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r' + ++seq }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    const submitted = []
    svc.setDeliverer(async (to, text) => {
      submitted.push({ to, text })
      return true
    })
    const { hub, sent } = makeHub(t)
    const scoped = scopeCoreForModule(
      { hub: { ...hub, subagentFor: () => () => 'ok' }, outbound: svc },
      'probe-broker',
    )

    const r = await scoped.hub.sendText('private:10001#qq/adapter-onebot', '抖音日报来了')
    assert.ok(r, '代发成功要返回真值，旧调用方语义不变')
    assert.deepEqual(
      submitted,
      [{ to: 'private:10001#qq/adapter-onebot', text: '抖音日报来了' }],
      '内容交给宿主代发器（引擎决断入口）',
    )
    assert.equal(sent.length, 0, 'broker 代发路径不应再直接调 hub')
  })
}
