import { tempV2Dir } from '../helpers/v2-data.js'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotsAccessor, BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { createOutboundRuntime } from '../../packages/app/runtime/outbound.ts'

export function registerDisposalTests({ fixture, silent, gate, sleep }) {
  test('主动发言只在指定实例确认收件后记入该会话', async (t) => {
    const spoken = [],
      registry = new BotRegistry()
    registry.add({
      platform: 'fixture',
      id: 'a',
      status: 'online',
      sendMessage: async (_id, content) => ({ ok: content !== '取消' }),
    })
    const hub = { noteProactive: (...args) => spoken.push(args) }
    const options = {
      core: { hub, bots: createBotsAccessor(registry) },
      deliverModule: (...args) => runtime.deliverModule(...args),
    }
    const f = fixture(t, options)
    const runtime = createOutboundRuntime({
      getConfig: f.config,
      logger: { child: () => silent },
      hub,
      use: () => null,
    })
    await f.modules.boot()
    f.write(
      'say-log',
      `
    export const name = 'say-log'
    export async function apply(ctx) {
      const target = { platform: 'fixture', botId: 'a', type: 'group', id: '1' }
      await ctx.sendTo(target, '普通消息')
      await ctx.sendTo(target, '取消', { proactive: true })
      await ctx.sendTo(target, '主动消息', { proactive: true, proactiveCause: '提醒' })
      await ctx.sendTo(target, '默认原因', { proactive: true })
    }
  `,
      true,
      '2.0.0-beta.20',
    )
    await f.modules.sync()
    assert.deepEqual(
      spoken.map(([room, segments, options]) => [
        room,
        segments[0].data.text,
        options.proactiveCause,
      ]),
      [
        ['group:1#fixture/a', '主动消息', '提醒'],
        ['group:1#fixture/a', '默认原因', 'module:say-log'],
      ],
    )
  })

  test('重名指令仍回滚，跨实例重名工具可同时注册，实例内部不可重复', async (t) => {
    const pipeline = new Pipeline()
    const f = fixture(t, { core: { pipeline } })
    f.write(
      'original',
      "export function apply(ctx) { ctx.command('ping', () => {}); ctx.tool({name:'probe'}) }",
    )
    await f.modules.boot()
    for (const [id, register] of [
      ['command-dupe', "ctx.command('PING', () => {})"],
      ['tool-dupe', "ctx.tool(() => [{name:'probe'},{name:'probe'}])"],
      ['declared-dupe', "ctx.tool(() => [], ['probe']); ctx.tool(() => [], ['probe'])"],
    ]) {
      f.write(id, "export function apply(ctx) { ctx.command('partial', () => {}); " + register + ' }')
      await f.modules.sync()
      await f.modules.sync()
      const row = f.modules.status().find((m) => m.id === id)
      assert.equal(row.enabled, false)
      assert.equal(row.running, null)
      assert.equal(row.conflictWith, id === 'command-dupe' ? 'original' : id)
      assert.deepEqual(
        pipeline.list().map((c) => c.name),
        ['ping'],
      )
    }
  })

  test('旧式工厂在真实会话才生成同名工具时，双方保留且已注册的工具不丢失', async (t) => {
    const f = fixture(t)
    f.write(
      'first-tool',
      "export function apply(ctx) { ctx.tool(w => w.sessionId === 'real' ? [{name:'late'}] : []) }",
    )
    await f.modules.boot()
    f.write('second-tool', "export function apply(ctx) { ctx.tool([{name:'orphan'},{name:'late'}]) }")
    await f.modules.sync()
    const tools = f.modules.buildTools({ sessionId: 'real', chat: { kind: 'group' } })
    const names = tools.map(t => t.name)
    assert.equal(new Set(names).size, 3)
    assert.match(names[0], /^aura-tool-late__i[0-9a-f]{24}$/)
    assert.equal(names[1], 'aura-tool-orphan')
    assert.match(names[2], /^aura-tool-late__i[0-9a-f]{24}$/)
    const status = f.modules.status()
    assert.deepEqual(status.find(m => m.id === 'first-tool').tools, names.slice(0, 1))
    assert.deepEqual(status.find(m => m.id === 'second-tool').tools, names.slice(1))
  })

  test('已启用的社区插件先校验必填项，补齐后自动启动并重新发布能力', async (t) => {
    const f = fixture(t)
    const id = 'required-config'
    const route = '/aurabot/api/ext/required-config/probe'
    const g = gate(t)
    f.write(
      id,
      `
    import { Schema } from 'aurabot'
    export const name = 'required-config'
    export const config = Schema.object({
      account: Schema.string().required().title('账号'),
      token: Schema.string().required().title('令牌'),
    })
    export function apply(ctx) {
      ${g.source}.setups++
      ctx.server.get('/probe', () => ({ ok: true }))
    }
  `,
    )
    await f.modules.boot()
    const status = () => f.modules.status().find((row) => row.id === id)
    function blocked(label) {
      assert.equal(status().enabled, true)
      assert.equal(status().running, null)
      assert.ok(status().configError.includes(label), status().error)
      assert.equal(
        f.modules.summarizeModules().modules.find((row) => row.id === id).availability,
        'error',
      )
      assert.equal(f.modules.hasRoute(route), false)
      assert.equal(g.state.setups, 0)
    }
    blocked('账号')
    f.setConfig({ ...f.config(), modules: { [id]: { enabled: false } } })
    await f.modules.sync()
    assert.equal(status().error, '')
    f.setConfig({ ...f.config(), modules: { [id]: { enabled: true } } })
    await f.modules.sync()
    blocked('账号')
    async function configure(settings) {
      const before = f.config()
      const ext = { ...before.ext, [id]: settings }
      f.setConfig({ ...before, ext })
      await f.modules.reloadOnConfigChange(before.ext, ext)
    }
    await configure({ account: 'test', token: '  ' })
    blocked('令牌')
    await configure({ account: 'test', token: 'fixture-only' })
    assert.equal(status().running, 'user')
    assert.equal(status().error, '')
    assert.equal(f.modules.hasRoute(route), true)
    assert.equal(g.state.setups, 1)
  })

  test('配置错误只阻止对应实例，其他实例仍可启动，补齐后能恢复', async (t) => {
    const f = fixture(t)
    const id = 'required-instances'
    f.write(
      id,
      `
    import { Schema } from 'aurabot'
    export const name = 'required-instances'
    export const reusable = true
    export const config = Schema.object({ value: Schema.number().required() })
    export function apply(ctx) { return { value: ctx.config.value } }
  `,
    )
    const instances = [
      { id: 'filled', config: { value: 0 } },
      { id: 'empty', config: {} },
    ]
    f.setConfig({ ...f.config(), ext: { [id]: { instances } } })
    await f.modules.boot()
    const status = () => f.modules.status().find((row) => row.id === id)
    const instance = (name) => status().instances.find((row) => row.id === name)
    assert.ok(status().configError)
    assert.ok(instance('empty').configError)
    assert.equal(instance('filled').running, 'user')
    const started = instance('filled').startedAt
    await f.modules.sync()
    assert.equal(instance('filled').startedAt, started)
    const before = f.config().ext
    const next = { [id]: { instances: [instances[0], { id: 'empty', config: { value: 2 } }] } }
    f.setConfig({ ...f.config(), ext: next })
    await f.modules.reloadOnConfigChange(before, next)
    assert.equal(instance('filled').startedAt, started)
    assert.equal(instance('empty').running, 'user')
    assert.ok(status().configError)
  })

  test('应用插件可声明内置服务依赖，并随 ctx.set 提供的必需服务启停', async (t) => {
    const f = fixture(t)
    const g = gate(t)
    f.write(
      'consumer',
      `
    export const inject = { required: ['permissions', 'dynamic'], optional: ['absent'] }
    export function apply(ctx) {
      ${g.source}.setups++
      ctx.on('dispose', () => ${g.source}.disposed++)
    }
  `,
    )
    f.write(
      'provider',
      `
    export function apply(ctx) {
      ${g.source}.provide = () => ctx.set('dynamic', { active: true })
    }
  `,
    )
    await f.modules.boot()
    assert.equal(g.state.setups, 0)
    const remove = g.state.provide()
    await f.modules.sync()
    assert.equal(g.state.setups, 1)
    remove()
    await f.modules.sync()
    assert.equal(g.state.disposed, 1)
    g.state.provide()
    await f.modules.sync()
    assert.equal(g.state.setups, 2)
  })

  test('开发工程在已运行框架中新建 TypeScript 插件、刷新、停用，不覆盖安装目录', async (t) => {
    const { createRepositoryPlugin } = await import('../../src/core/module/scaffold.ts')
    const project = tempV2Dir(join(tmpdir(), 'aurabot-project-'))
    const old = { ...process.env }
    t.after(() => {
      for (const name of ['AURABOT_DEV', 'AURABOT_DEV_PLUGINS']) {
        if (old[name] === undefined) delete process.env[name]
        else process.env[name] = old[name]
      }
    })
    process.env.AURABOT_DEV = '1'
    process.env.AURABOT_DEV_PLUGINS = join(project, 'plugins')
    const pipeline = new Pipeline()
    const f = fixture(t, { core: { pipeline } })
    f.write('installed', "export function apply(ctx) { ctx.command('existing', () => {}) }")
    await f.modules.boot()
    const root = process.env.AURABOT_DEV_PLUGINS
    const add = (name, repo = 'team/first') => createRepositoryPlugin(root, repo, name, '示例', true)
    assert.equal(add('sample').ok, false)
    for (const repo of ['first', 'second']) {
      const dir = join(root, 'team', repo)
      mkdirSync(join(dir, '.git'), { recursive: true })
      mkdirSync(join(dir, repo === 'first' ? 'modules' : 'data/modules'), { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true }))
    }
    f.write('team/installed', 'export function apply() {}')
    for (const name of ['installed', '../bad', 'chat', 'xx/yy']) assert.equal(add(name).ok, false)
    const result = add('sample')
    assert.ok(result.ok, result.message)
    assert.equal(result.file, join(root, 'team/first/modules/sample/src/index.ts'))
    const manifest = JSON.parse(readFileSync(join(result.dir, 'package.json'), 'utf8'))
    assert.equal(manifest.devDependencies.aurabot, undefined)
    assert.match(readFileSync(result.file, 'utf8'), /import \{ Schema, type Ctx \} from 'aurabot'/)
    assert.match(manifest.scripts.build, /--external:aurabot\b/)
    assert.equal(manifest.scripts.postinstall, undefined)
    const tsconfig = JSON.parse(readFileSync(join(result.dir, 'tsconfig.json'), 'utf8'))
    const [declarations] = tsconfig.compilerOptions.paths.aurabot
    assert.equal(join(result.dir, declarations), join(project, 'packages/sdk/aurabot.d.ts'))
    assert.equal(add('sample').ok, false)
    assert.equal(add('sample', 'team/second').ok, false)
    mkdirSync(join(result.dir, 'lib'))
    writeFileSync(join(result.dir, 'lib/index.js'), "throw Error('不能加载旧产物')")
    const row = () => f.modules.status().find((m) => m.id === 'team/sample')
    const waitFor = async (check) => {
      for (let i = 0; i < 100 && !check(); i++) await sleep(50)
    }
    await waitFor(() => row()?.localDevelopment)
    assert.equal(row()?.running, null)
    assert.equal(f.config().modules['team/sample'], undefined)
    f.setConfig({ ...f.config(), modules: { ...f.config().modules, 'team/sample': { enabled: true } } })
    await f.modules.sync()
    assert.equal(row()?.running, 'user', JSON.stringify(row()))
    assert.equal(row().name, '示例')
    const panel = f.modules.panelSource('team/sample')
    assert.match(panel, /示例/)
    const panelViews = new Function('React', panel)({})
    assert.equal(typeof panelViews.default, 'function')
    assert.equal(typeof panelViews.Setup, 'function')
    const oldRuntime = f.modules.use('team/sample')
    const oldRevision = row().panelRevision
    const entry = join(result.dir, 'client/client.ts')
    writeFileSync(entry, 'export default function Updated(){ return "fresh-panel" }')
    await waitFor(() => row().panelRevision !== oldRevision)
    assert.notEqual(row().panelRevision, oldRevision)
    const updated = f.modules.panelSource('team/sample')
    assert.match(updated, /fresh-panel/)
    writeFileSync(entry, 'export default (')
    await waitFor(() => f.modules.reloadDiagnostics().recent[0]?.failed)
    assert.equal(f.modules.reloadDiagnostics().recent[0]?.failed, true)
    assert.equal(f.modules.panelSource('team/sample'), updated)
    await f.modules.sync()
    assert.equal(f.modules.use('team/sample'), oldRuntime)
    assert.deepEqual(
      pipeline
        .list()
        .map((c) => c.name)
        .sort(),
      ['existing', 'sample'],
    )
    writeFileSync(result.file, "export function apply(ctx) { ctx.command('changed', () => {}) }")
    await waitFor(() => pipeline.list().some((c) => c.name === 'changed'))
    assert.deepEqual(
      pipeline
        .list()
        .map((c) => c.name)
        .sort(),
      ['changed', 'existing'],
    )
    f.setConfig({
      ...f.config(),
      modules: { ...f.config().modules, 'team/sample': { enabled: false } },
    })
    await f.modules.sync()
    assert.equal(row().running, null)
    assert.deepEqual(
      pipeline.list().map((c) => c.name),
      ['existing'],
    )
  })
}
