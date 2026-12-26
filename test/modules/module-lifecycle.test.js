import { registerShutdownTests } from './module-lifecycle-shutdown.cases.js'
import { registerServicesTests } from './module-lifecycle-services.cases.js'
import { registerDisposalTests } from './module-lifecycle-disposal.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModules } from '../../src/core/module/index.ts'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const silent = { info() {}, debug() {}, warn() {}, error() {} }

async function bounded(promise) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('等待测试模块超时')), 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function fixture(t, { core = {}, builtins = [], onSetConfig, deliverModule } = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-module-lifecycle-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  const previousGlobal = globalThis.aurabot
  process.env.AURABOT_DATA_DIR = dir
  let cfg = { modules: {}, ext: {}, safeMode: false, debug: false }
  const warnings = []
  const modules = createModules({
    ctx: {},
    core,
    deliverModule,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = onSetConfig ? onSetConfig(next) : next
    },
    logger: { child: () => ({ ...silent, warn: (...args) => warnings.push(args.join(' ')) }) },
    version: 'test',
    builtins,
  })
  t.after(() => {
    modules.dispose()
    if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previousDir
    if (previousGlobal === undefined) delete globalThis.aurabot
    else globalThis.aurabot = previousGlobal
  })
  return {
    dir,
    modules,
    warnings,
    config: () => cfg,
    setConfig: (next) => {
      cfg = next
    },
    write(id, code, enabled = true, minPluginVersion) {
      if (enabled)
        cfg = { ...cfg, modules: { ...cfg.modules, [id]: { ...cfg.modules[id], enabled: true } } }
      const path = join(dir, 'modules', id)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'index.mjs'), code)
      writeFileSync(
        join(path, 'package.json'),
        JSON.stringify({
          name: id,
          type: 'module',
          main: 'index.mjs',
          aurabot: { api: 3, minPluginVersion },
        }),
      )
    },
  }
}

function gate(t) {
  const key = '__aurabot_module_lifecycle_' + randomUUID()
  let enter, release
  const entered = new Promise((resolve) => {
    enter = resolve
  })
  const ready = new Promise((resolve) => {
    release = resolve
  })
  const state = {
    enter,
    ready,
    setups: 0,
    disposed: 0,
    cleanups: 0,
    events: 0,
    delayed: 0,
    ticks: 0,
  }
  globalThis[key] = state

  t.after(() => {
    release()
    delete globalThis[key]
  })
  return { state, entered, release, source: 'globalThis[' + JSON.stringify(key) + ']' }
}

registerShutdownTests({ fixture, gate, bounded, sleep })

registerServicesTests({ fixture, gate, bounded })

registerDisposalTests({ fixture, silent, gate, sleep })

function pluginEnvironment(t, root, repo = '', dev = true) {
  const vars = {
    AURABOT_DEV: dev ? '1' : '0',
    AURABOT_DEV_PLUGINS: root,
    AURABOT_DEV_REPOSITORY: repo,
  }
  for (const [key, value] of Object.entries(vars)) {
    const prev = process.env[key]
    t.after(() => {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    })
    process.env[key] = value
  }
}

test('平级开发仓库优先于安装包，跨插件 TS 依赖可重载，数据库仍需显式选择', async (t) => {
  const project = tempV2Dir(join(tmpdir(), 'aurabot-dev-siblings-'))
  const repo = join(project, '社区 插件')
  pluginEnvironment(t, join(project, 'framework', 'plugins'), repo)
  const plugin = (slug, src, base = repo, kind = 'plugin') => {
    const dir = join(base, 'data', 'modules', slug)
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: '@team/' + slug,
        main: 'lib/index.js',
        type: 'module',
        aurabot: { api: 3, kind },
      }),
    )
    writeFileSync(join(dir, 'src/index.ts'), src)
    return join(dir, 'src')
  }
  const shared = plugin('shared', 'export function apply(){}')
  const command = join(shared, 'command.ts')
  const update = (name) =>
    writeFileSync(
      command,
      "export class Shared {constructor(readonly name:string='" + name + "') {}}",
    )
  update('first')
  plugin(
    'subscriber',
    "import {Shared} from '../../shared/src/command.js'; export function apply(ctx){ctx.command(new Shared().name,()=>{})}",
  )
  plugin('duplicate', "export function apply(ctx){ctx.command('local',()=>{})}")
  plugin(
    'database-test',
    "export function apply(ctx){ctx.command('driver',()=>{})}",
    repo,
    'service',
  )
  plugin('ignored', "throw Error('不允许扫描相邻仓库')", join(project, 'other'))
  const pipeline = new Pipeline()
  const f = fixture(t, { core: { pipeline } })
  f.write('team/duplicate', "export function apply(ctx){ctx.command('installed',()=>{})}")
  await f.modules.boot()
  const commands = () =>
    pipeline
      .list()
      .map((c) => c.name)
      .sort()
  assert.ok(!f.modules.status().some((s) => s.id === 'team/ignored'))
  assert.deepEqual(commands(), ['local'])
  f.setConfig({ ...f.config(), modules: { ...f.config().modules, 'team/subscriber': { enabled: true } } })
  await f.modules.sync()
  assert.deepEqual(commands(), ['first', 'local'], f.warnings.join('\n'))
  update('second')
  for (let i = 0; i < 100 && !commands().includes('second'); i++) await sleep(50)
  assert.deepEqual(commands(), ['local', 'second'], f.warnings.join('\n'))
  f.setConfig({
    ...f.config(),
    modules: { ...f.config().modules, 'team/database-test': { enabled: true } },
  })
  await f.modules.sync()
  assert.deepEqual(commands(), ['driver', 'local', 'second'])
})

test('同 ID 的开发源码与安装包切换时保留配置，热重载失败不会误用市场版', async (t) => {
  const project = tempV2Dir(join(tmpdir(), 'aurabot-source-priority-'))
  const root = join(project, 'plugins')
  const repo = join(root, 'team', 'example')
  const local = join(repo, 'data/modules/probe')
  const id = 'team/probe'
  pluginEnvironment(t, root)
  const f = fixture(t)
  const code = `
    import { readFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { Schema } from 'aurabot'
    export const config = Schema.object({ word: Schema.string() })
    export function apply(ctx, cfg) {
      const asset = readFileSync(join(ctx.baseDir, 'dist', 'value.txt'), 'utf8')
      return { value: [asset, cfg.word, version].join('/') }
    }
  `
  const market = join(f.dir, 'modules', id)
  const installed = "const version = 'release'\n" + code
  f.write(id, installed)
  mkdirSync(join(market, 'dist'))
  writeFileSync(join(market, 'dist/value.txt'), 'market')
  writeFileSync(join(market, '.aurabot-source.json'), '{}')
  f.config().ext[id] = { word: 'saved' }
  const row = () => f.modules.status().find((m) => m.id === id)
  const value = () => f.modules.use(id)?.value
  const waitFor = async (check) => {
    for (let i = 0; i < 100 && !check(); i++) await sleep(50)
    assert.ok(check(), JSON.stringify(row()))
  }
  await f.modules.boot()
  assert.equal(value(), 'market/saved/release')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(local, 'src'), { recursive: true })
  mkdirSync(join(local, 'dist'))
  writeFileSync(join(local, 'dist/value.txt'), 'source')
  const entry = join(local, 'src/index.ts')
  writeFileSync(entry, "throw Error('broken-source')")
  writeFileSync(join(local, 'package.json'), JSON.stringify({
    name: '@team/probe', type: 'module', main: 'lib/index.js', version: '0.0.1', aurabot: { api: 3 },
  }))
  await waitFor(() => row()?.error.includes('broken-source'))
  assert.equal(row().localDevelopment, true)
  assert.equal(row().running, null)
  const helper = join(local, 'src/version.ts')
  writeFileSync(helper, "export const version = 'first'")
  writeFileSync(entry, "import { version } from './version.js'\n" + code)
  await waitFor(() => value() === 'source/saved/first')
  writeFileSync(helper, "export const version = 'second'")
  await waitFor(() => value() === 'source/saved/second')
  writeFileSync(entry, "throw Error('bad-edit')")
  await waitFor(() => row()?.error.includes('bad-edit'))
  assert.equal(value(), 'source/saved/second')
  assert.equal(readFileSync(join(market, 'index.mjs'), 'utf8'), installed)
  renameSync(repo, join(project, 'parked'))
  await waitFor(() => value() === 'market/saved/release')
  assert.equal(row().localDevelopment, false)
  assert.equal(row().community, true)
  assert.equal(row().error, '')
  assert.deepEqual(f.config().ext[id], { word: 'saved' })
})

test('正常模式忽略开发目录，开发模式仍遵守已有插件开关和安全模式', async (t) => {
  const project = tempV2Dir(join(tmpdir(), 'aurabot-source-mode-'))
  const root = join(project, 'plugins')
  const repo = join(root, 'team', 'example')
  const local = join(repo, 'modules/probe')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(local, 'src'), { recursive: true })
  writeFileSync(join(local, 'package.json'), JSON.stringify({
    name: '@team/probe', type: 'module', main: 'lib/index.js', aurabot: { api: 3 },
  }))
  writeFileSync(join(local, 'src/index.ts'), "export function apply(){return { value: 'source' }}")
  for (const dev of [false, true]) await t.test(dev ? '开发模式' : '正常模式', async (t) => {
    pluginEnvironment(t, root, '', dev)
    const f = fixture(t)
    const id = 'team/probe'
    f.write(id, "export function apply(){return { value: 'market' }}", false)
    await f.modules.boot()
    const row = () => f.modules.status().find((m) => m.id === id)
    assert.equal(row().localDevelopment, dev)
    assert.equal(row().enabled, false)
    f.config().modules[id] = { enabled: false }
    await f.modules.sync()
    assert.equal(row().running, null)
    f.config().modules[id].enabled = true
    await f.modules.sync()
    assert.equal(f.modules.use(id).value, dev ? 'source' : 'market')
    f.config().safeMode = true
    await f.modules.sync()
    assert.equal(row().running, null)
  })
})

test('插件清单同时约束指令和工具，控制台保留注册记录', async t => {
  const pipeline = new Pipeline()
  const f = fixture(t, { core: { pipeline } })
  f.write('qq-only', "export function apply(ctx){ctx.command('probe',()=>{});ctx.tool([{name:'onlyqq'}])}")
  const path = join(f.dir, 'modules', 'qq-only', 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  pkg.aurabot.platforms = ['qq', 'onebot']
  writeFileSync(path, JSON.stringify(pkg))
  await f.modules.boot()
  assert.equal(pipeline.list().length, 1, f.warnings.join(' '))
  for (const platform of ['qq', 'onebot', 'telegram', 'discord', 'feishu']) {
    const target = { platform, botId: 'test', type: 'group', id: 'room' }
    const expected = platform === 'onebot' || platform === 'qq' ? 1 : 0
    assert.equal(pipeline.list({ ...target, target, bot: { platform, id: 'test' } }).length, expected, platform)
    assert.equal(f.modules.buildTools({ sessionId: 'real', target, chat: { kind: 'group' } }).length, expected, platform)
  }
})

test('社区生图插件通过连接探测后进入动态单选，热停用移除，生图主服务可稍后启动', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6kAAAAASUVORK5CYII=',
    'base64',
  )
  const server = createServer((req, res) => res.end(req.method === 'POST' ? png : 'ready'))
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const f = fixture(t)
  const options = () => f.modules.schemaOptions('imagegen.providers', {})
  const base = await options()
  f.write(
    'demo-image',
    `export async function apply(ctx) {
    await ctx.imageProviders.register({
      label:'本地画图',
      probe: async signal => (await fetch('http://127.0.0.1:${server.address().port}',{signal})).ok,
      generate: async ({signal,prompt}) => new Uint8Array(await (await fetch('http://127.0.0.1:${server.address().port}',{signal,method:'POST',body:prompt})).arrayBuffer())
    })
  }`,
  )
  await f.modules.boot()
  const candidate = (await options()).find((row) => row.label === '本地画图')
  assert.ok(candidate, JSON.stringify(f.warnings))
  assert.match(candidate.value, /^plugin:/)
  const { createImageGen } = await import('../../packages/modules/imagegen/engine.ts')
  const { normalize } = await import('../../src/core/config/index.ts')
  const cfg = normalize({ imageGen: { enabled: true, provider: candidate.value } })
  const gen = createImageGen({
    providers: f.modules.services.get('image-providers'),
    getConfig: () => cfg,
    log: { info() {} },
  })
  assert.deepEqual(await gen.generate('蓝色小鱼'), png)
  await f.modules.stop('demo-image')
  assert.equal(gen.enabled(), false)
  assert.deepEqual(await options(), base)
})

test('适配器冷启动时 Hook、根 Clash 与分组 Clash 都已经初始化', async t => {
  const started = []
  const record = async ctx => {
    await Promise.resolve()
    started.push(ctx.instanceId)
  }
  const f = fixture(t, { builtins: [
    { id: 'adapter-probe', kind: 'adapter', apply(ctx) { started.push(ctx.instanceId) } },
    { id: 'http', kind: 'service', reusable: true, apply: record },
    { id: 'hook', apply: record },
  ] })
  f.setConfig({
    ...f.config(),
    modules: { 'adapter-probe': { enabled: true }, hook: { enabled: true }, http: { enabled: true } },
    ext: { http: { instances: [{ id: 'child', enabled: true, detached: true, config: {} }] } },
  })
  await f.modules.boot()
  assert.deepEqual(started, ['hook', 'http', 'http@child', 'adapter-probe'])
})
