import test from 'node:test'
import assert from 'node:assert/strict'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { runToolTurn } from '../../src/core/llm/tool-turn.ts'
import { deferredChatTools } from '../../src/core/module/kernel/chat-tools.ts'
import { sessionStreamProxy } from '../../src/core/llm/usage/proxy.ts'
import { createDialogue } from '../../src/core/llm/session-turn.ts'
import { normalize } from '../../src/core/config/index.ts'

const loader = 'aura-tool-load_tools'
function setup() {
  let calls = 0
  const cfg = {}
  const live = new Map()
  function register(id) {
    const rec = {
      key: id, moduleId: id.split('@')[0], source: 'user',
      def: { toolSummary: ({ tools }) => tools.join('、') },
      tools: [({ session }) => [
        { name: 'base_' + id, description: '常驻', always: true, execute: () => ({ ok: true }) },
        ...(session?.authority >= 4 ? [{
          name: 'act_' + id, description: '调用', properties: { input: { type: 'string' } },
          required: ['input'], execute: ({ input }) => ({ ok: true, input, calls: ++calls }),
        }] : []),
      ]],
    }
    live.set(id, rec)
    return rec
  }
  for (const id of ['one', 'two', 'three', 'four']) register(id)
  const registry = createContributions(live, () => cfg, assert.fail, assert.fail)
  const where = { sessionId: 'chat', level: 'full', session: { authority: 5 },
    actors: () => ['alice'], selfId: 'bot', chat: { chatId: 'group:g', kind: 'group' },
    target: { type: 'group', platform: 'sandbox', botId: 'main', id: 'g' } }
  const turn = (context = where, token = Symbol()) => {
    const all = () => registry.chatTools(context, false, { turn: token })
    const get = name => all().find(t => t.name === name)
    return { all, get, load: (...plugins) => get(loader).execute({ plugins }) }
  }
  return { cfg, live, register, registry, where, turn, calls: () => calls }
}

test('内置媒体过滤器逐个检查发言者，工具展开与执行时仍复核', async () => {
  const { cfg, register, where, turn, calls } = setup()
  const media = register('imagegen')
  media.source = 'builtin'
  media.def.filter = true
  cfg.pluginFilters = { imagegen: { expression: 'session.userId !== "blocked"' } }
  const mixed = turn({ ...where, actors: () => ['alice', 'blocked'] })
  assert.equal(mixed.get('aura-tool-base_imagegen'), undefined)
  assert.doesNotMatch(mixed.get(loader).description, /imagegen/)
  const allowed = turn()
  assert.equal((await allowed.load('imagegen')).ok, true)
  const draw = allowed.get('aura-tool-act_imagegen')
  cfg.pluginFilters.imagegen.expression = 'session.userId !== "alice"'
  assert.equal((await draw.execute({ input: 'hello' })).ok, false)
  assert.equal(calls(), 0)
})

test('仅可见工具产生摘要，整批校验，不重复传 schema，热重载与卸载后旧句柄失效', async () => {
  const { turn, where, register, live, calls, registry } = setup()
  const room = turn()
  assert.ok(room.get('aura-tool-base_one'))
  assert.equal(room.get('aura-tool-act_one'), undefined)
  assert.match(room.get(loader).description, /one：act_one/)
  assert.doesNotMatch(room.get(loader).description, /base_one|input/)
  for (const ids of [[], ['one', 'one'], ['one', 'invalid'], ['__proto__']])
    assert.equal((await room.load(...ids)).ok, false)
  assert.equal(room.get('aura-tool-act_one'), undefined)
  assert.equal((await room.load('one', 'two')).loaded, 2)
  assert.equal(calls(), 0)
  const action = room.get('aura-tool-act_one')
  assert.deepEqual(action.parameters.required, ['input'])
  assert.equal((await action.execute({ input: 'yes' })).calls, 1)
  assert.ok(registry.toolCounts('chat').loaded === 2)
  register('one')
  assert.equal((await action.execute({ input: 'no' })).ok, false)
  assert.equal(room.get('aura-tool-act_one'), undefined)
  live.delete('two')
  assert.equal(room.get('aura-tool-act_two'), undefined)
  where.session.authority = 1
  assert.equal(room.get(loader), undefined)
  assert.equal(calls(), 1)
})

test('常驻工具在插件停用、重载和回合切换后也拒绝执行旧请求', async () => {
  const { live, register, turn } = setup()
  const a = turn()
  const handle = a.get('aura-tool-base_one')
  assert.ok((await handle.execute({})).ok)
  live.get('one').stopped = true
  assert.equal((await handle.execute({})).ok, false)
  live.get('one').stopped = false
  register('one')
  assert.equal((await handle.execute({})).ok, false)
  const fresh = a.get('aura-tool-base_one')
  turn().all()
  assert.equal((await fresh.execute({})).ok, false)
})

test('同一任务不驱逐，跨轮 LRU、三轮闲置和五分钟超时，执行会续期', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 5000 })
  const { turn } = setup()
  const start = turn()
  await start.load('one', 'two', 'three', 'four')
  assert.equal(start.get(loader), undefined)
  await start.get('aura-tool-act_one').execute({ input: 'ok' })
  const next = turn()
  assert.ok(next.get('aura-tool-act_one'))
  assert.equal(next.get('aura-tool-act_two'), undefined)
  assert.ok(turn().get('aura-tool-act_one'))
  assert.ok(turn().get('aura-tool-act_one'))
  const fourth = turn()
  assert.equal(fourth.get('aura-tool-act_one'), undefined)
  await fourth.load('one')
  t.mock.timers.tick(300000)
  assert.ok(fourth.get('aura-tool-act_one'))
  assert.equal(turn().get('aura-tool-act_one'), undefined)
})

test('遗留配置不再覆盖框架的工具加载规则', () => {
  const { cfg, register, turn } = setup()
  register('one@beta')
  cfg.toolLoading = { 'one@beta': 'off', two: 'always', three: 'lazy', 'shangxueink/roco-merchant': 'lazy' }
  assert.ok(!Object.hasOwn(normalize(cfg), 'toolLoading'))
  const a = turn()
  assert.match(a.get(loader).description, /one@beta：/)
  assert.ok(!a.get('aura-tool-act_two'))
  assert.ok(a.get('aura-tool-base_three'))
})

test('插件实例、跨账号会话、不同发言人和重新授权均不共用加载状态', async () => {
  const { register, turn, where } = setup()
  register('one@beta')
  const a = turn()
  await a.load('one')
  assert.match(a.get(loader).description, /one@beta：/)
  assert.ok(!a.get('aura-tool-act_one@beta'))
  const handle = a.get('aura-tool-act_one')
  for (const field of [{ sessionId: 'b' }, { target: { ...where.target, botId: 'b' } }])
    assert.ok(!turn({ ...where, ...field }).get('aura-tool-act_one'))
  assert.ok(!turn({ ...where, actors: () => ['bob'] }).get('aura-tool-act_one'))
  assert.equal((await handle.execute({ input: 'no' })).ok, false)
  assert.ok(!turn().get('aura-tool-act_one'))
})

test('工具说明过期后仍可按准确名称调用，权限变化、热重载、换人均使旧句柄失效', async () => {
  const { turn, where, cfg, register, calls } = setup()
  const name = 'aura-tool-act_one'
  const first = turn()
  await first.load('one')
  await first.get(name).execute({ input: '开始' })
  for (let i = 0; i < 3; i++) turn().all()
  const expired = turn()
  const direct = () => deferredChatTools(expired.all()).find(tool => tool.name === name)
  assert.equal(expired.get(name), undefined)
  const tool = direct()
  assert.equal((await tool.execute({ input: '继续' })).calls, 2)
  assert.equal(expired.get(name), undefined)
  for (const args of [{}, { input: 1 }, { input: 'ok', typo: 1 }])
    assert.match((await tool.execute(args)).message, /load_tools/)
  cfg.pluginFilters = { one: { expression: 'session.userId !== "alice"' } }
  assert.equal((await tool.execute({ input: '拒绝' })).ok, false)
  delete cfg.pluginFilters
  register('one')
  assert.equal((await tool.execute({ input: '旧插件' })).ok, false)
  const updated = direct()
  turn({ ...where, actors: () => ['bob'] }).all()
  assert.equal((await updated.execute({ input: '换人' })).ok, false)
  assert.equal(calls(), 2)
})

test('Harness 仅向模型提供当前已展开工具，保留宿主工具且每次请求只发送一次', async () => {
  const requests = [], observed = []
  const hidden = { name: 'aura-tool-steam_subscription', deferLoading: true }
  const host = { name: 'host_lookup', deferLoading: true }
  const visible = [{ name: loader }, host]
  const request = Object.freeze({
    sessionId: 'chat', tools: Object.freeze([...visible, hidden]),
    messages: [{ role: 'developer', id: 'update', content: [
      { type: 'tool-addition', toolName: hidden.name },
      { type: 'tool-addition', toolName: host.name },
    ] }],
    toolHistory: { tools: [visible[0], hidden], updates: [{ messageId: 'update', additions: [host, hidden] }] },
  })
  const send = options => hook(options, () => {
    requests.push(options)
    return (async function* () { yield { type: 'finish' } })()
  })
  const hook = sessionStreamProxy(id => id === 'chat' ? 'group:g' : '', undefined,
    options => observed.push(options), undefined, send)
  for (const input of [request, { ...request, tools: visible }, { ...request, sessionId: 'other' }])
    for await (const chunk of send(input)) assert.equal(chunk.type, 'finish')
  assert.equal(requests.length, 3)
  assert.deepEqual(observed, requests.slice(0, 2))
  for (const item of observed) {
    assert.deepEqual(item.tools, visible)
    assert.deepEqual(item.toolHistory.tools, [visible[0]])
    assert.deepEqual(item.toolHistory.updates[0].additions, [host])
    assert.deepEqual(item.messages[0].content, [request.messages[0].content[1]])
  }
  assert.equal(requests[2].tools, request.tools)
})

test('直接对话不必先展开就可精确调用，错误名称和权限不足不能执行', async () => {
  const { turn, where, calls } = setup()
  const name = 'aura-tool-act_one'
  for (const [target, authority, success] of [[name, 5, true], [name + '_typo', 5, false], [name, 1, false]]) {
    const current = turn({ ...where, session: { authority } })
    const model = {
      async *stream({ messages, tools }) {
        assert.ok(!tools.some(tool => tool.name === name))
        if (messages.length) {
          assert.equal(messages.at(-1).isError, !success)
          yield { type: 'text-delta', text: '完成' }
        } else {
          yield { type: 'block-end', block: { type: 'tool-call', id: 'test', name: target,
            arguments: JSON.stringify({ input: 'ok' }) } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        }
      },
    }
    await runToolTurn(model, { messages: [] }, { available: current.all, active: () => true })
  }
  assert.equal(calls(), 1)
})

test('直接对话三次模型请求分别提供概览、真实工具和执行回执，不向历史写入工具定义', async () => {
  const { registry, calls } = setup()
  const requests = []
  const model = {
    async *stream(request) {
      const step = requests.push(structuredClone(request)) - 1
      if (step < 2) {
        const args = step ? { input: 'hello' } : { plugins: ['one'] }
        yield { type: 'block-end', block: { type: 'tool-call', id: 'step' + step,
          name: step ? 'aura-tool-act_one' : loader, arguments: JSON.stringify(args) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'text-delta', text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    },
  }
  const dialogue = createDialogue({
    isOwner: () => true,
    tools: (where, opts) => registry.chatTools(where, true, opts),
    generate: (_, turn) => runToolTurn(model, { messages: [] }, turn),
  })
  const answer = await dialogue.respond({
    authority: 5, userId: 'alice', isPrivate: true, type: 'private',
    target: { platform: 'sandbox', botId: 'bot', type: 'private', id: 'alice' },
  }, { sessionId: 'direct' }, () => true)
  assert.equal(answer, '完成')
  assert.equal(calls(), 1)
  assert.equal(requests.length, 3)
  assert.ok(!requests[0].tools.some(t => t.name === 'aura-tool-act_one'))
  assert.ok(requests[1].tools.some(t => t.name === 'aura-tool-act_one'))
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /properties|required/)
})
