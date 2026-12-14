import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { roomMemory } from '../../packages/modules/memory/rooms.ts'
import { createDialogue, sessionOwner } from '../../src/core/llm/session-turn.ts'
import { runToolTurn } from '../../src/core/llm/tool-turn.ts'
import { createSessionBindings } from '../../packages/modules/chat/session/bindings.ts'
import { cleanupDir } from '../helpers/cleanup.js'

test('平台记忆重启后保留，读取和遗忘均按机器人、会话和发言人隔离，切换人格可续用', async (t) => {
  const storage = await testDatabase(t)
  const root = mkdtempSync(join(tmpdir(), 'rooms-'))
  const open = () =>
    roomMemory(
      () => storage,
      () => join(root, 'rooms.sqlite'),
      () => true,
    )
  let service = open()
  t.after(() => {
    service.close()
    cleanupDir(root)
  })
  const w = { room: '["matrix","work","group","88"]', persona: '雪', user: '42' }
  const tool = (w, name) => service.tools(w).find((t) => t.name === 'memory_' + name)
  const { id } = await tool(w, 'remember').execute({ text: '我喜欢山城的雾' })
  service.close()
  service = open()
  for (const other of [
    { ...w, room: '["matrix","other","group","88"]' },
    { ...w, user: '77' },
    { ...w, room: '["discord","work","group","88"]' },
  ]) {
    assert.deepEqual(await service.recall(other, '山城', 3), [])
    assert.equal((await tool(other, 'forget').execute({ id })).removed, false)
  }
  assert.equal((await service.recall(w, '山城', 3))[0].id, id)
  const otherPersona = { ...w, persona: '晴' }
  assert.equal((await service.recall(otherPersona, '山城', 3))[0].id, id)
  await tool(otherPersona, 'remember').execute({ text: '我喜欢山城的雾' })
  assert.equal((await service.recall(w, '山城', 3)).length, 1)
  assert.equal((await tool(w, 'forget').execute({ id })).removed, true)
  assert.deepEqual(await service.recall(otherPersona, '山城', 3), [])
})

test('同一长会话的角色变化会更新同名工具参数，移除权限会注销工具', () => {
  const tools = new Map()
  let actions = ['ban', 'title']
  const agent = {
    id: 'role',
    ctx: {
      tools: {
        register(tool) {
          tools.set(tool.name, tool)
          return () => tools.delete(tool.name)
        },
      },
      systemPrompt: { context: () => () => {} },
    },
  }
  const bindings = createSessionBindings({
    log: console,
    assertActive() {},
    botSelfId: () => 'account',
    buildTools: () => actions.length
      ? [{ name: 'aura-tool-admin', parameters: { properties: { action: { enum: actions } } } }]
      : [],
    turnGuard: {},
    outbound: {},
    turnState: new Map(),
  })
  const mount = () => bindings.mount(agent, { chatId: 'group:g', kind: 'group' }, 'social')
  mount()
  assert.equal(tools.size, 1)
  actions = ['ban']
  mount()
  assert.deepEqual(tools.get('aura-tool-admin').parameters.properties.action.enum, ['ban'])
  actions = []
  mount()
  assert.equal(tools.size, 0)
  bindings.dispose()
})

test('DSH 长会话在请求冻结前注册工具，仅续用历史请求头中的旧名称', async () => {
  const current = {
    name: 'save_sticker',
    legacyTools: [{ name: 'collect_sticker', execute: () => 'ok' }],
  }
  for (const history of [undefined, { tools: [{ name: 'collect_sticker' }] }]) {
    const registry = new Map(),
      listeners = new Map()
    const bindings = createSessionBindings({
      log: console,
      assertActive() {},
      botSelfId: () => 'sandbox-bot',
      buildTools: () => [current],
      turnGuard: {},
      outbound: {},
      turnState: new Map(),
    })
    const agent = {
      session: { id: 'sandbox', requestHeader: () => history },
      ctx: {
        tools: {
          register(tool) {
            registry.set(tool.name, tool)
            return () => registry.delete(tool.name)
          },
        },
        on(name, fn) {
          listeners.set(name, fn)
          return () => listeners.delete(name)
        },
        systemPrompt: { context: () => () => {} },
      },
    }
    bindings.mount(agent, { chatId: 'private:admin', kind: 'private' }, 'full')
    const request = Object.freeze({
      sessionId: 'sandbox',
      tools: Object.freeze([...registry.values()]),
    })
    const stream = listeners.get('llm/stream')
    if (stream) await stream(request, () => Promise.resolve())
    assert.deepEqual(
      request.tools.map((tool) => tool.name),
      history ? ['save_sticker', 'collect_sticker'] : ['save_sticker'],
    )
    if (history) assert.equal(await registry.get('collect_sticker').execute({}), 'ok')
    bindings.dispose()
    assert.equal(registry.size, 0)
  }
})

test('模型请求在执行前重验主人与可用工具，重复编号只执行一次', async () => {
  for (const requestName of ['change', 'old_change'])
    for (const revoke of [false, true]) {
      let owner = true,
        calls = 0,
        claims = 0
      const session = {
        target: { platform: 'matrix', botId: 'home', type: 'private', id: '42' },
        isPrivate: true,
        type: 'private',
        userId: '42',
        channelId: 'dm',
        messageId: 'original',
        bot: { selfId: 'bot' },
        authority: 4,
        elements: [
          { type: 'text', attrs: { content: '哈哈' } },
          { type: 'quote', attrs: { id: 'old', content: '以后叫我大王' }, children: [{ type: 'at', attrs: { id: 'old' } }] },
          { type: 'at', attrs: { id: 'bot' } },
          { type: 'at', attrs: { id: 'friend' } },
          { type: 'at', attrs: { id: 'all' } },
        ],
      }
      const tool = {
        name: 'change',
        description: 'test',
        parameters: { type: 'object' },
        execute() {
          assert(sessionOwner('actual'))
          calls++
          return { ok: true }
        },
      }
      tool.legacyTools = [{ ...tool, name: 'old_change' }]
      const model = {
        async *stream(request) {
          if (request.messages.length === 0) {
            assert.deepEqual(
              request.tools.map((t) => t.name),
              ['change'],
            )
            if (revoke) owner = false
            const block = { type: 'tool-call', id: 'c', name: requestName, arguments: '{}' }
            yield { type: 'block-end', index: 0, block }
            yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { test: true } }
          } else if (request.messages.length === 2 && !revoke) {
            assert.deepEqual(request.messages[0].source.replayState, { test: true })
            yield { type: 'block-end', index: 0, block: request.messages[0].content[0] }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
          } else {
            assert.equal(request.messages.at(-1).isError, revoke)
            yield { type: 'text-delta', text: '完成' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          }
        },
      }
      let sourceMessage
      const dialogue = createDialogue({
        isOwner: () => owner,
        tools: (where) => {
          sourceMessage = where.sourceMessage
          assert.equal(sourceMessage('old'), undefined)
          assert.deepEqual(sourceMessage('original'), {
            userId: '42', text: '哈哈', authority: owner ? 4 : 0, mentionIds: ['friend'],
          })
          return where.level === 'full' ? [tool] : []
        },
        generate: (_, turn) =>
          runToolTurn(model, { model: 'stub', provider: 'stub', messages: [] }, turn, () => {}),
      })
      assert.equal(
        await dialogue.respond(
          session,
          { sessionId: 'actual' },
          () => true,
          () => [],
          () => {
            claims++
            return true
          },
        ),
        '完成',
      )
      assert.equal(calls, revoke ? 0 : 1)
      assert.equal(claims, calls)
      assert.equal(sessionOwner('actual'), undefined)
      assert.equal(sourceMessage('original'), undefined)
    }
})
