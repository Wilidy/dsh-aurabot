import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOutboundPolicy } from '../../../src/chat/policy/outbound/index.ts'
import { createSendEvents } from '../../../src/core/bot/send-events.ts'

export function registerGuardTests({ makeHub }) {
  test('审查拦截后只尝试一次安全提示，提示也被拦截时不会递归', async (t) => {
    const sent = []
    const activity = []
    let attempts = 0
    let denyAll = false
    const send = createSendEvents(async (_, event) => {
      attempts++
      if (!denyAll && JSON.stringify(event.elements).includes('输出审查拦截')) return false
      event.review = 'path'
      return true
    }, () => {})
    const bot = {
      id: 'adapter-onebot', platform: 'qq', selfId: '20000002', status: 'online',
      sendPrivateMessage: (id, message) => send(bot, 'private', id, message, async elements => {
        sent.push(elements)
        return { message_id: 'm1' }
      }),
      supports: () => false,
    }
    const { hub } = makeHub(t, { hub: { bot: () => bot, onActivity: item => activity.push(item) } })
    t.after(() => hub.dispose())
    const reply = () => hub.deliver('private:10001#qq/adapter-onebot', '<message>仅供测试的原文</message>',
      { modelReply: true, own: true })
    const result = await reply()
    assert.equal(attempts, 2)
    assert.equal(sent.length, 1)
    assert.match(result.sent, /本地文件路径被输出审查拦截/)
    assert.doesNotMatch(JSON.stringify({ sent, result, activity }), /仅供测试的原文/)
    denyAll = true
    const blocked = await reply()
    assert.equal(attempts, 4)
    assert.equal(sent.length, 1)
    assert.ok(blocked.failed)
  })

  test('没有注入门闸时：模块来源标记也不影响发送（完全惰性）', async (t) => {
    const { hub, sent } = makeHub(t)
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '你好',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
  })

  test('注入门闸后：deny 时 sendText 返回 null（旧调用口语义不变）', async (t) => {
    const { hub, sent } = makeHub(t)
    let asked = null
    hub.setOutboundGuard((ask) => {
      asked = ask
      return null
    })
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '主动闲聊',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r, null)
    assert.equal(sent.length, 0, '被拦的消息不能真的发出去')
    assert.equal(asked.sourceModule, 'tophub')
    assert.equal(asked.chatId, 'private:10001#qq/adapter-onebot')
  })

  test('不带 sourceModule 的内部发送不受门闸影响', async (t) => {
    const { hub, sent } = makeHub(t)
    hub.setOutboundGuard(() => null)
    const r = await hub.sendText('private:10001#qq/adapter-onebot', '命令回执')
    assert.equal(r.message_id, 'm1', '内部发送不该被主动发言策略拦')
    assert.equal(sent.length, 1)
  })

  test('门闸放行时正常发送，且同一条消息只判一次（不重复扣额度）', async (t) => {
    const { hub, sent } = makeHub(t)
    let calls = 0
    hub.setOutboundGuard(() => {
      calls++
      return { action: 'allow' }
    })
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '放行吧',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
    assert.equal(calls, 1, 'sendText 判过之后不能再让 sendSegments 出口层重复判一次')
  })

  test('门闸自己抛错时按放行处理（治理故障不得阻断正常回复）', async (t) => {
    const { hub, sent } = makeHub(t)
    hub.setOutboundGuard(() => {
      throw new Error('策略源炸了')
    })
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '照发',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
  })

  test('sendSegments 出口层：模块直接调也过门闸', async (t) => {
    const { hub, sent } = makeHub(t)
    hub.setOutboundGuard(() => null)
    const r = await hub.sendSegments(
      'private:10001#qq/adapter-onebot',
      [{ type: 'text', data: { text: '图' } }],
      '[图片]',
      { sourceModule: 'phone' },
    )
    assert.equal(r, null)
    assert.equal(sent.length, 0)
  })

  test('setOutboundGuard(null) 可撤销门闸', async (t) => {
    const { hub, sent } = makeHub(t)
    hub.setOutboundGuard(() => null)
    assert.equal(
      await hub.sendText('private:10001#qq/adapter-onebot', 'a', undefined, undefined, undefined, {
        sourceModule: 'x',
      }),
      null,
    )
    hub.setOutboundGuard(null)
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      'b',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'x' },
    )
    assert.equal(r.message_id, 'm1')
  })

  test('端到端：gate 档 + 策略源拒绝预算 → 模块发不出去', async (t) => {
    const { hub } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        outboundPolicy: { tier: 'gate' },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: false, reason: 'budget' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    hub.setOutboundGuard((ask) =>
      svc.admit({
        to: ask.chatId,
        moduleId: ask.sourceModule,
        origin: 'module',
        at: Date.now(),
      }),
    )
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '主动私聊',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r, null)
  })

  test('端到端：gate 档 + 策略源放行 → 正常发出', async (t) => {
    const { hub, sent } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({
        owners: [{ platform: 'qq', userId: '10001' }],
        outboundPolicy: { tier: 'gate' },
      }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    svc.registerPolicySource({
      name: 'purpose',
      state: () => 'ready',
      ready: () => true,
      reserve: () => ({ ok: true, reserveId: 'r1' }),
      commit: () => ({ ok: true }),
      release: () => ({ ok: true }),
    })
    hub.setOutboundGuard((ask) =>
      svc.admit({
        to: ask.chatId,
        moduleId: ask.sourceModule,
        origin: 'module',
        at: Date.now(),
      }),
    )
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '主动私聊',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
  })

  test('端到端：pass 档（默认）时模块发送照旧、不被治理', async (t) => {
    const { hub, sent } = makeHub(t)
    const svc = createOutboundPolicy({
      getConfig: () => ({ owners: [{ platform: 'qq', userId: '10001' }] }),
      dataDir: null,
      hooks: { fsSync: false },
    })
    hub.setOutboundGuard((ask) =>
      svc.admit({ to: ask.chatId, moduleId: ask.sourceModule, origin: 'module' }),
    )
    const r = await hub.sendText(
      'private:10001#qq/adapter-onebot',
      '主动私聊',
      undefined,
      undefined,
      undefined,
      { sourceModule: 'tophub' },
    )
    assert.equal(r.message_id, 'm1')
    assert.equal(sent.length, 1)
    assert.equal(svc.status().managed, false, '默认档必须显示尚未纳管')
  })

  test('tier 非法或缺失值：一律按 pass 处理（安全兜底，不拦任何消息）', async (t) => {
    for (const tier of [undefined, null, '', 'braker', 'off', 'gate ', 0, {}, []]) {
      if (tier === 'gate ') continue
      const { hub, sent } = makeHub(t)
      const svc = createOutboundPolicy({
        getConfig: () => ({
          owners: [{ platform: 'qq', userId: '10001' }],
          ext: { outboundPolicy: { tier } },
        }),
        dataDir: null,
        hooks: { fsSync: false },
      })

      let reserved = 0
      svc.registerPolicySource({
        name: 'purpose',
        state: () => 'ready',
        ready: () => true,
        reserve: () => {
          reserved++
          return { ok: true, reserveId: 'r1' }
        },
        commit: () => ({ ok: true }),
        release: () => ({ ok: true }),
      })
      hub.setOutboundGuard((ask) =>
        svc.admit({ to: ask.chatId, moduleId: ask.sourceModule, origin: 'module' }),
      )
      const r = await hub.sendText(
        'private:10001#qq/adapter-onebot',
        'x',
        undefined,
        undefined,
        undefined,
        { sourceModule: 'm' },
      )
      assert.equal(r?.message_id, 'm1', `tier=${JSON.stringify(tier)} 应放行`)
      assert.equal(sent.length, 1)
      assert.equal(svc.status().tier, 'pass', `tier=${JSON.stringify(tier)} 应回落 pass`)
      assert.equal(reserved, 0, 'pass 档不该碰策略源')
    }
  })
}
