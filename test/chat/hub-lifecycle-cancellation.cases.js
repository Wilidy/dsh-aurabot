import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { OneBotError } from '../../packages/adapters/qq/onebot-v11/src/client.ts'

export function registerCancellationTests({ deferred, root, createHub, config, CHAT, setup, ownerChat, OWNER, withDeadline, OTHER, event, settle }) {
  test('回复拆条发送中卸载，已开始的请求结束后不再发送下一条', { timeout: 5000 }, async (t) => {
    const entered = deferred()
    const gate = deferred()
    t.after(() => gate.resolve())
    const sends = []
    process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'deliver-'))
    const fake = createFakeDsh({ brain: async () => '' })
    const hub = createHub({
      dsh: fake.ctx,
      getConfig: () => config({}),
      log: { info() {}, debug() {}, warn() {}, error() {} },
      onebot: {
        async call(action, params) {
          sends.push({ action, params })
          entered.resolve()
          await gate.promise
          return { message_id: 1 }
        },
      },
    })
    t.after(() => {
      try {
        hub.dispose?.()
      } finally {
        fake.dispose()
      }
    })
    const work = hub.deliver(CHAT, '第一条|||第二条')
    await entered.promise
    hub.dispose()
    gate.resolve()
    await work
    assert.equal(sends.length, 1)
  })

  test('卸载会停止私聊输入状态的定时更新', { timeout: 5000 }, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    const entered = deferred()
    const gate = deferred()
    t.after(() => gate.resolve(''))
    const { hub, calls } = setup(t, {
      cfg: config({}),
      brain: async () => {
        entered.resolve()
        return gate.promise
      },
    })
    const work = hub
      .pushToSession(ownerChat, [{ type: 'text', text: '输入状态' }], OWNER)
      .catch((error) => error)
    await entered.promise
    const typingCount = () => calls.filter((c) => c.action === 'set_input_status').length
    assert.equal(typingCount(), 1)
    hub.dispose()
    t.mock.timers.tick(45_000)
    assert.equal(typingCount(), 1, '卸载后不应继续发送正在输入状态')
    gate.resolve('')
    await work
  })

  test('卸载会结束后台回复等待，而不用等模型或超时', { timeout: 5000 }, async (t) => {
    const { hub, fake } = setup(t)
    const followup = deferred()
    const entered = deferred()
    t.after(() => followup.resolve())
    const create = fake.ctx.services.sessionController.create
    fake.ctx.services.sessionController.create = async (args) => {
      const result = await create(args)
      fake.agents.get(result.sessionId).followup = () => {
        entered.resolve()
        return followup.promise
      }
      return result
    }
    const work = hub
      .runSystemTurn('waiting', '后台等待', '等待回复', { timeoutMs: 5000 })
      .catch((error) => error)
    await entered.promise
    hub.dispose()
    const result = await withDeadline(work)
    assert.equal(result.code, 'AURABOT_DISPOSED')
  })

  test('卸载会结束调试面板的回复等待', { timeout: 5000 }, async (t) => {
    const { hub, fake } = setup(t, { cfg: config({ debug: true }) })
    const followup = deferred()
    const entered = deferred()
    t.after(() => followup.resolve())
    const create = fake.ctx.services.sessionController.create
    fake.ctx.services.sessionController.create = async (args) => {
      const result = await create(args)
      fake.agents.get(result.sessionId).followup = () => {
        entered.resolve()
        return followup.promise
      }
      return result
    }
    const work = hub.debugSay('调试等待', { timeoutMs: 5000 })
    await entered.promise
    hub.dispose()
    const result = await withDeadline(work)
    assert.equal(result.ok, false)
    assert.match(result.message, /已卸载/)
  })

  test('注销函数重复调用不会删掉后来注册的同名工具和上下文', async () => {
    const fake = createFakeDsh({ brain: async () => '' })
    const { sessionId } = await fake.ctx.services.sessionController.create({ agentPreset: 'test' })
    const agent = fake.agents.get(sessionId)
    const oldTool = agent.ctx.tools.register({ name: 'one' })
    assert.throws(() => agent.ctx.tools.register({ name: 'one' }), /already registered/)
    oldTool()
    const newTool = { name: 'one' }
    agent.ctx.tools.register(newTool)
    oldTool()
    assert.equal(agent.tools.get('one'), newTool)
    const oldContext = agent.ctx.systemPrompt.context({ name: 'ctx' })
    assert.throws(() => agent.ctx.systemPrompt.context({ name: 'ctx' }), /already registered/)
    oldContext()
    const newContext = { name: 'ctx' }
    agent.ctx.systemPrompt.context(newContext)
    oldContext()
    assert.equal(agent.contexts.get('ctx'), newContext)
    const first = agent.ctx.tools.restrict({ deny: ['shared'] })
    const second = agent.ctx.tools.restrict({ deny: ['shared'] })
    first()
    first()
    assert.equal(agent.denied.has('shared'), true)
    second()
    assert.equal(agent.denied.has('shared'), false)
  })
  test('网关明确没连上时，发送失败的消息进补发队列', { timeout: 5000 }, async (t) => {
    const { createOutbox } = await import('../../packages/modules/chat/delivery/outbox.ts')
    const dir = mkdtempSync(join(root, 'outbox-'))
    const outbox = createOutbox({
      log: { info() {}, warn() {}, debug() {} },
      file: join(dir, 'queue.json'),
    })
    let calls = 0
    const onebot = {
      connected: false,
      async call() {
        calls++
        throw new OneBotError('send_private_msg', { message: '没连上 QQ 网关' }, { transport: true })
      },
    }
    const { hub } = setup(t, { cfg: config({}), onebot, outbox })
    const r = await hub.sendText(`private:${OTHER}#qq/adapter-onebot`, '测试补发')
    assert.equal(r && r.queued, true, '确定没发出去的发送应返回 queued')
    assert.equal(calls, 0, '离线时不该再打网关')
    assert.equal(outbox.status().count, 1, '消息应进补发队列')
  })

  test('用量接入：真实会话事件记一次，失败重试分别记，非 Aurabot 会话不记', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const s = setup(t)
    const usage = await import('../../src/core/llm/usage/usage.ts')
    const storage = await testDatabase(t)
    usage.initUsage(() => storage)
    t.after(() => usage.closeUsage())
    await s.hub.onMessage(event('建立用量测试会话'))
    t.mock.timers.tick(15001)
    await settle()
    const sid = s.hub.sessions()[CHAT]?.sessionId
    assert.ok(sid)
    const at = Date.now()
    const e = {
      seq: 10000,
      time: at,
      type: 'assistant/attempt',
      data: {
        turn: 70,
        step: 0,
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 800, cacheWriteTokens: 100 },
      },
    }
    s.hub.onSessionEvent({ id: sid }, e)
    s.hub.onSessionEvent({ id: sid }, e)
    s.hub.onSessionEvent({ id: 'session-unrelated' }, e)
    const read = async () => (await usage.usageReport({ range: 'all' })).current
    assert.equal((await read()).totalTokens, 1010)
    assert.equal((await read()).byChat[0].key, CHAT)
    s.hub.onSessionEvent(
      { id: sid },
      { seq: 10001, time: at, type: 'llm/retry-started', data: { turn: 70, step: 0 } },
    )
    s.hub.onSessionEvent({ id: sid }, { ...e, seq: 10002 })
    assert.equal((await read()).runs, 2)
    assert.equal((await read()).totalTokens, 2020)
  })

  test('QQ 私聊模型收到本轮消息 ID，按 Satori 引用且可关闭时间注入', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    const inputs = [],
      contexts = []
    const { hub, calls } = setup(t, {
      cfg: config({ ext: { chat: { timeContext: false } } }),
      brain: async ({ text, ctxText }) => {
        inputs.push(text)
        contexts.push(ctxText)
        return '<message><quote id="1"/>收到</message>'
      },
    })
    await hub.onMessage(event())
    t.mock.timers.tick(60_000)
    await settle()
    assert.match(inputs[0], /<message id="1"/)
    assert.doesNotMatch(inputs[0], /【当前本机时间】/)
    assert.doesNotMatch(contexts[0], /【当前本机时间】/)
    const message = calls.find((c) => c.action === 'send_private_msg')?.params.message
    assert.deepEqual(message?.[0], { type: 'reply', data: { id: '1' } })
    assert.equal(message?.[1]?.data.text, '收到')
  })
}
