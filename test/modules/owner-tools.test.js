import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, Config } from '../../packages/modules/owner-commands/index.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'

test('管理员和主人可使用群名单指令，管理工具执行时重新校验当前权限', async () => {
  const registered = []
  let build
  const ctx = {
    config: schemaDefaults(Config),
    provide() {},
    command(name, description, options) {
      return {
        description() { return this },
        authority(authority) { options = { ...options, authority }; return this },
        action: (handler) => registered.push({ name, options, handler }),
      }
    },
    tool: (fn) => {
      build = fn
    },
    defineTool: (tool) => tool,
    turnFromOwner: () => true,
    bots: { get: () => ({ id: 'sandbox-bot', selfId: 'sandbox-bot' }) },
    root: { config: {} },
    get: () => null,
  }
  apply(ctx)
  const managementCommands = registered.filter(entry => entry.name !== 'inspect')
  assert.equal(registered.find(entry => entry.name === 'inspect').options.authority, 4)
  assert.deepEqual(managementCommands.map((entry) => entry.name).sort(), [
    '将此群移出黑名单', '将此群移出白名单', '将此群添加至白名单', '将此群添加至黑名单',
    '权限 <操作:text>',
  ].sort())
  for (const { options, handler } of managementCommands) {
    assert.equal(options.authority, 4)
    assert.equal(typeof handler, 'function')
  }
  assert.deepEqual(ctx.config, { help: false, inspect: true, mood: false, state: false })
  const session = { authority: 3 }
  const where = {
    session,
    sessionId: 's',
    chat: { chatId: 'example', kind: 'group' },
    actors: () => ['a'],
    target: { platform: 'sandbox', botId: 'sandbox-bot', type: 'group', id: 'g' },
  }
  assert.deepEqual(build(where), [])
  session.authority = 4
  const tools = build(where)
  assert.ok(tools.some((t) => t.name === 'remember_for_owner'))
  const activity = tools.find((t) => t.name === 'set_chat_activity')
  session.authority = 1
  assert.equal((await activity.execute({ mode: 'silent' })).ok, false)
})
