import { createFakeDsh } from '../helpers/fake-dsh.js'
import { createHub, qqBot, sessionOf } from '../helpers/hub.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalize } from '../../src/core/config/index.ts'

test('群内取消无需再次 @，只唤醒原主会话一次', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aura-group-task-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const cfg = normalize({ enabled: true, setupDone: true, forceDelegation: false, longTasks: false,
    workspaceDir: join(root, 'workspace'),
    owners: [{ platform: 'qq', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'qq', id: '777' }] },
    model: { provider: 'fake', model: 'fake-1' },
    voice: { enabled: false }, stickers: { enabled: false, collect: false },
  })
  const replies = []
  let activation, started, disposed = 0
  const pending = Promise.withResolvers()
  const fake = createFakeDsh({ brain: async ({ text, callTool, toolNames }) => {
    if (text.includes('后台任务结束通知')) {
      assert.match(text, /已取消/)
      assert.equal((await callTool('aura-tool-task', { action: 'start', goal: '不允许' })).ok, false)
      return '<message>停下来了</message>'
    }
    assert.ok(toolNames.includes('aura-tool-task'))
    started = await callTool('aura-tool-task', { action: 'start', goal: '等待测试' })
    return '<message>收到</message>'
  } })
  fake.ctx.subagents = {
    getProvider: () => ({ continuable: true }),
    async startActivation(spec) {
      activation = spec
      return { childId: spec.childId, result: pending.promise, dispose: async () => { disposed++ } }
    },
  }
  const bot = qqBot({ async call(action, params) {
    if (action === 'send_group_msg') replies.push(JSON.stringify(params.message))
    return { message_id: replies.length + 10 }
  } }, '20002')
  const controls = []
  const hub = createHub({
    askModel: async (request) => {
      const input = JSON.parse(request.text)
      controls.push({
        text: input.当前发言,
        noTools: request.noTools,
        choices: input.任务.map((row) => row.id),
      })
      return JSON.stringify({ action: 'stop', ids: [input.任务[0].id] })
    },
    bot: () => bot,
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: { debug() {}, warn: console.warn, info() {}, error: console.error },
    services: n => n === 'session-authority' ? { read: (_, x) => x.userId === '10001' ? 5 : 1 } : null,
  })
  fake.ctx.on('session/event', hub.onSessionEvent)
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(root)
  })
  let mid = 0
  async function say(content, mention = false) {
    const s = sessionOf(bot, { message_type: 'group', group_id: 777, self_id: 20002,
      message_id: ++mid, user_id: 10001, sender: { user_id: 10001, nickname: '小学' },
      message: [...(mention ? [{ type: 'at', data: { qq: '20002' } }] : []),
        { type: 'text', data: { text: content } }] })
    Object.defineProperty(s, 'authority', { value: 5 })
    return hub.onMessage(s)
  }
  await say('请帮我运行脚本吧', true)
  await t.waitFor(() => assert.ok(started), { timeout: 20000 })
  assert.equal(started.ok, true, started.message)
  await t.waitFor(() => assert.ok(activation))
  assert.equal(activation.agentPreset, 'aurabot-subagent')
  await say('算了吧 不做了')
  assert.deepEqual(controls, [{ text: '算了吧 不做了', noTools: true, choices: [started.id] }])
  await t.waitFor(() => assert.equal(disposed, 1))
  pending.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '迟到' }] })
  await t.waitFor(() => assert.equal(replies.length, 2))
  assert.match(replies[1], /停下来了/)
  assert.equal(fake.turns.length, 2)
  assert.equal(fake.turns[0].sessionId, fake.turns[1].sessionId)
})
