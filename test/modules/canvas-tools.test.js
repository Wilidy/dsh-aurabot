import test from 'node:test'
import assert from 'node:assert/strict'
import { runToolTurn } from '../../src/core/llm/tool-turn.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync } from 'node:fs'
import { tempV2Dir } from '../helpers/v2-data.js'
import { randomUUID } from 'node:crypto'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { deferredChatTools, loaderName } from '../../src/core/module/kernel/chat-tools.ts'
import { inspectName } from '../../src/core/module/kernel/tool-instance.ts'
import { mainTool } from '../../packages/modules/chat/subagent/policy.ts'

function devices({ name = 'device_status', summary, config = Schema.object({ room: Schema.string() }) } = {}) {
  const calls = []
  const make = instance => ({
    key: 'probe' + (instance ? '@' + instance : ''), moduleId: 'probe', instance,
    def: { config }, source: 'user', lifetime: new AbortController(),
    tools: [{ name, summary, description: '设备', execute: () => {
      calls.push(instance)
      return { ok: true, instance }
    } }],
  })
  const a = make(), b = make('living')
  const live = new Map([[a.key, a], [b.key, b]])
  const ids = new Map([...live.keys()].map(key => [key, randomUUID()]))
  const blocked = new Set()
  const cfg = { ownerLevel: 'full', ext: { probe: { room: '电视', instances: [
    { id: 'living', config: { room: '电视' } },
  ] } } }
  const registry = createContributions(live, () => cfg, assert.fail, assert.fail,
    key => !blocked.has(key), key => ids.get(key))
  for (const record of live.values()) registry.validateTools(record)
  const where = { chat: { kind: 'private' }, target: { type: 'private', platform: 'sandbox' },
    level: 'full', sessionId: 'test', session: {
      privateOwner: true, authority: 5, participantRanks: [5], platformTurn: true,
    } }
  const options = { turn: Symbol() }
  const tools = () => registry.chatTools(where, false, options)
  return { registry, calls, ids, blocked, a, b, live, make, cfg, where, options, tools }
}

test('相同配置分开注册，目录、工具归属、折叠直调和展开均使用实例名', async () => {
  const f = devices({ summary: '设备开关' })
  const summaryCalls = []
  f.a.toolSummary = ({ tools }) => { summaryCalls.push(tools); return '设备' }
  const tools = f.tools()
  assert.deepEqual(summaryCalls, [['device_status']])
  const [a, b] = deferredChatTools(tools)
  assert.notEqual(a.name, b.name)
  const names = [a.name, b.name]
  assert.deepEqual([...f.registry.registeredNames()], names)
  assert.deepEqual(f.registry.toolCatalog().map(tool => tool.name), names)
  assert.equal(f.registry.toolOwner(b.name), 'probe')
  assert.equal(f.registry.toolOwner('device_status'), undefined)
  const inspect = tools.find(tool => tool.name === inspectName)
  const info = await Promise.all(names.map(tool => inspect.execute({ tool })))
  assert.deepEqual(info.map(item => item.instance), [...f.ids.values()])
  assert.deepEqual(info[0].config, info[1].config)
  assert.equal((await b.execute({})).instance, 'living')
  const loader = tools.find(tool => tool.name === loaderName)
  assert.equal((await loader.execute({ tools: ['device_status'] })).ok, false)
  assert.equal((await loader.execute({ tools: [b.name] })).loaded, 1)
  const loaded = f.tools().find(tool => tool.name === b.name)
  await loaded.execute({})
  assert.deepEqual(f.calls, ['living', 'living'])
  f.blocked.add(f.b.key)
  assert.equal((await loaded.execute({})).ok, false)
  assert.equal((await inspect.execute({ tool: b.name })).ok, false)
})

test('新代次、配置映射变化和撤权立即作废旧调用及配置查询', async () => {
  for (const change of [
    f => f.live.set(f.b.key, f.make('living')),
    f => f.ids.set(f.b.key, randomUUID()),
    f => f.b.lifetime.abort(),
    f => { Object.assign(f.where.session, { authority: 0, participantRanks: [0], privateOwner: false }) },
  ]) {
    const f = devices()
    const [, b, inspect] = f.tools()
    const direct = f.registry.buildTools(f.where)[1]
    change(f)
    assert.equal((await b.execute({})).ok, false)
    assert.equal((await direct.execute({})).ok, false)
    assert.equal((await inspect.execute({ tool: b.name })).ok, false)
    assert.deepEqual(f.calls, [])
  }
})

test('嵌套数组、字典、元组和联合分支按原 Schema 排除 secret，只向主人私聊返回声明字段', async () => {
  const secret = Schema.string().role('secret')
  const f = devices({ config: Schema.intersect([
    Schema.object({ room: Schema.string(), pin: secret, rows: Schema.array(Schema.dict(Schema.object({
      host: Schema.string(), code: secret,
    }))) }),
    Schema.object({ mixed: Schema.union([
      Schema.object({ value: Schema.string(), color: Schema.string() }),
      Schema.object({ value: secret }),
    ]), pair: Schema.tuple([Schema.string(), secret]) }),
  ]) })
  Object.assign(f.cfg.ext.probe, { pin: 'hidden', undeclared: 'hidden', pair: ['ok', 'hidden'],
    rows: [{ home: { host: 'test', code: 'hidden' } }], mixed: { value: 'hidden', color: 'blue' } })
  const [a, , inspect] = f.tools()
  const result = await inspect.execute({ tool: a.name })
  assert.deepEqual(result.config, { room: '电视', rows: [{ home: { host: 'test' } }],
    mixed: { color: 'blue' }, pair: ['ok'] })
  assert.equal((await inspect.execute({ tool: '../../config' })).ok, false)
  f.where.session.privateOwner = false
  assert.equal((await inspect.execute({ tool: a.name })).ok, false)
  assert.ok(!f.tools().some(tool => tool.name === inspectName))
  assert.deepEqual(f.calls, [])
})

test('原工具权限不可通过实例后缀绕过，后缀和检查工具名称由框架保留', () => {
  const f = devices({ name: 'device_control' })
  assert.equal(mainTool(f.tools()[0].name, f.where.session, false), false)
  f.where.session.authority = 1
  f.where.session.participantRanks = [1]
  assert.deepEqual(f.tools(), [])
  assert.deepEqual(f.registry.buildTools(f.where), [])
  assert.throws(() => devices({ name: inspectName }))
  assert.throws(() => devices({ name: 'probe__i' + 'a'.repeat(24) }))
  const long = devices({ name: 'device_status_'.repeat(4) }).tools()
  assert.equal(long[0].name.length, 64)
  assert.notEqual(long[0].name, long[1].name)
})

test('模型请求在途发生重载，即使新旧 UUID 相同也不能将旧请求转交新实例', async () => {
  const f = devices()
  let round = 0
  const model = {
    async *stream({ tools, messages }) {
      if (round++) {
        assert.equal(messages.at(-1).isError, true)
        yield { type: 'text-delta', text: '工具已过期' }
        return
      }
      const name = tools[1].name
      const replacement = f.make('living')
      f.live.set(replacement.key, replacement)
      f.registry.validateTools(replacement)
      assert.equal(f.tools()[1].name, name)
      yield { type: 'block-end', block: { type: 'tool-call', id: 'old', name, arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
  }
  assert.equal(await runToolTurn(model, { messages: [] }, { available: f.tools, active: () => true }), '工具已过期')
  assert.deepEqual(f.calls, [])
})

test('实例配置路径已被替换为目录时拒绝查询，不返回本地路径', async t => {
  const root = tempV2Dir(join(tmpdir(), 'tool-path-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const f = devices()
  const [a, , inspect] = f.tools()
  const path = join(root, 'config', 'instances', f.ids.get(f.a.key), 'config.json')
  mkdirSync(path, { recursive: true })
  const result = await inspect.execute({ tool: a.name })
  assert.equal(result.ok, false)
  assert.ok(!result.message.includes(root))
})
