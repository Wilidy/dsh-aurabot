import { tempV2Dir } from '../helpers/v2-data.js'
import { publicPluginSettings } from '../../src/core/config/plugin-settings.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotsAccessor, BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { createOutboundRuntime } from '../../packages/app/runtime/outbound.ts'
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

test('demo save 只跳过本次进程的本地插件，不改变已有开关或执行插件入口', async (t) => {
  const { safeLaunch } = await import('../../src/core/runtime/safe-mode.ts')
  assert.equal(safeLaunch(['save'], {}), true)
  assert.equal(safeLaunch(['--safe'], {}), true)
  assert.equal(safeLaunch(['--plugin-repo=save'], {}), false)
  const old = process.env.AURABOT_SAFE_MODE
  t.after(() => {
    if (old == null) delete process.env.AURABOT_SAFE_MODE
    else process.env.AURABOT_SAFE_MODE = old
  })
  process.env.AURABOT_SAFE_MODE = '1'
  const f = fixture(t)
  const g = gate(t)
  f.write('local-startup', `const gate = ${g.source}
    gate.events++
    export function apply() { gate.setups++ }`)
  await f.modules.boot()
  const status = () => f.modules.status().find(item => item.id === 'local-startup')
  assert.equal(status().safeSkipped, true)
  assert.equal(f.config().modules['local-startup'].enabled, true)
  assert.equal(f.config().safeMode, false)
  assert.equal(g.state.events, 0)
  process.env.AURABOT_SAFE_MODE = '0'
  await f.modules.sync()
  assert.equal(status().safeSkipped, false)
  assert.equal(g.state.setups, 1)
})

test('未启用的社区模块不会执行入口，启停再启后路由恢复', async (t) => {
  const f = fixture(t)
  const g = gate(t)
  const id = 'switchable'
  const route = '/aurabot/api/ext/switchable/probe'
  f.write(
    id,
    `
    const gate = ${g.source}
    gate.events++
    export const name = 'switchable'
    export function apply(ctx) {
      gate.setups++
      ctx.server.get('/probe', () => ({ ok: true }))
    }
  `,
    false,
  )
  const root = join(f.dir, 'modules', id)
  const panel = 'return () => null'
  writeFileSync(join(root, 'panel.js'), panel)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: id,
      type: 'module',
      main: 'index.mjs',
      aurabot: {
        api: 3,
        panel: 'panel.js',
        settings: [{ key: 'greeting', type: 'text', default: '你好' }],
      },
    }),
  )
  await f.modules.boot()
  assert.equal(f.modules.status().find((mod) => mod.id === id).settings[0].key, 'greeting')
  assert.equal(f.modules.panelSource(id), panel)
  assert.equal(g.state.events, 0)
  assert.equal(f.modules.hasRoute(route), false)
  for (const enabled of [true, false, true]) {
    f.setConfig({ ...f.config(), modules: { [id]: { enabled } } })
    await f.modules.sync()
    assert.equal(f.modules.hasRoute(route), enabled)
  }
  assert.equal(g.state.setups, 2)
})

test('热更新先验入口，失败后恢复旧命令、监听与路由，异步清理不与新实例重叠', async t => {
  const pipeline = new Pipeline()
  const f = fixture(t, { core: { pipeline } })
  const g = gate(t)
  const source = version => `
    const state = ${g.source}
    export function apply(ctx) {
      if (state.setups !== state.cleanups) throw Error('overlap')
      state.setups++
      ctx.on('dispose', async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        state.cleanups++
      })
      ctx.on('check', () => state.events++)
      ctx.command('probe', () => {})
      ctx.server.get('/read', () => ({ version: '${version}' }))
      if ('${version}' === 'broken') throw Error('broken')
      return {version:'${version}'}
    }
  `
  f.write('hot-test', source('first'))
  await f.modules.boot()
  const entry = join(f.dir, 'modules', 'hot-test', 'index.mjs')
  writeFileSync(entry, 'export function apply(')
  await f.modules.sync()
  assert.equal(g.state.cleanups, 0)
  assert.equal(f.modules.use('hot-test').version, 'first')
  writeFileSync(entry, source('broken'))
  await f.modules.sync()
  assert.equal(g.state.setups, 3)
  assert.equal(g.state.cleanups, 2)
  assert.equal(f.modules.use('hot-test').version, 'first')
  await f.modules.sync()
  assert.equal(g.state.setups, 3)
  writeFileSync(entry, source('second'))
  await Promise.all([f.modules.sync(), f.modules.sync()])
  assert.equal(g.state.setups, 4)
  assert.deepEqual(pipeline.list().map(item => item.name), ['probe'])
  assert.deepEqual(await f.modules.handle('/aurabot/api/ext/hot-test/read'), { version: 'second' })
  f.modules.emit('check')
  assert.equal(g.state.events, 1)
  await f.modules.shutdown()
  assert.equal(g.state.cleanups, 4)
  assert.equal(pipeline.list().length, 0)
})

test('异步定时任务收到取消信号并结束之后才替换实例', async t => {
  const g = gate(t)
  const f = fixture(t)
  f.write('timer-test', `export function apply(ctx) {
    const state = ${g.source}
    ctx.setTimeout(async () => {
      state.enter()
      await state.ready
      if (ctx.signal.aborted) state.cleanups++
    }, 1)
  }`)
  await f.modules.boot()
  await bounded(g.entered)
  f.write('timer-test', `export function apply() {
    const state = ${g.source}
    state.setups++
    return {finished: state.cleanups}
  }`)
  const changing = f.modules.sync()
  await sleep(40)
  assert.equal(g.state.setups, 0)
  g.release()
  await bounded(changing)
  assert.equal(f.modules.use('timer-test').finished, 1)
  assert.equal(g.state.setups, 1)
})

test('旧版插件停用时可读取表单和独立前端，保存不加载入口，首次启用读取新配置', async (t) => {
  const f = fixture(t)
  const g = gate(t)
  const id = 'preview'
  f.write(id, `
    import { Schema } from '@aurabot/plugin-api'
    const gate = ${g.source}
    gate.events++
    export const usage = '先填写配置'
    export const configSections = [{ title: '用量', fields: ['quota'] }]
    export const config = Schema.object({
      provideTool: Schema.boolean().default(true).description('是否提供工具'),
      token: Schema.string().role('secret').default('internal'),
      quota: Schema.number().min(1).default(500000).hidden(),
    })
    export function apply(ctx, config) {
      gate.setups++
      gate.values = config
    }
  `, false)
  const dist = join(f.dir, 'modules', id, 'dist')
  mkdirSync(dist)
  const panel = 'return ({ draftSettings }) => draftSettings.quota'
  writeFileSync(join(dist, 'panel.js'), panel)
  await f.modules.boot()
  const status = () => f.modules.status().find((mod) => mod.id === id)
  const before = status()
  assert.equal(before.usage, '先填写配置')
  assert.deepEqual(before.configSections, [{ title: '用量', fields: ['quota'] }])
  assert.equal(before.settings[2].hidden, true)
  assert.equal(before.panel, true)
  assert.equal(f.modules.panelSource(id), panel)
  assert.deepEqual(before.settings.map((s) => s.type), ['boolean', 'password', 'number'])
  assert.equal(before.defaults.quota, 500000)
  assert.equal(JSON.stringify(before).includes('internal'), false)
  const values = { provideTool: false, token: 'new-token', quota: 300 }
  f.setConfig({ ...f.config(), ext: { [id]: values } })
  await f.modules.sync()
  assert.equal(g.state.events, 0)
  assert.equal(g.state.setups, 0)
  assert.deepEqual(publicPluginSettings(f.config().ext, f.modules.fields)[id], {
    provideTool: false, token: '', tokenSet: true, quota: 300,
  })
  f.setConfig({ ...f.config(), modules: { [id]: { enabled: true } } })
  await f.modules.sync()
  assert.equal(g.state.events, 1)
  assert.equal(g.state.setups, 1)
  for (const [key, value] of Object.entries(values)) assert.equal(g.state.values[key], value)
  assert.deepEqual(status().settings, before.settings)
})

test('停用的单文件脚本只读取声明，动态配置不会执行或生成残缺表单', async (t) => {
  const f = fixture(t)
  const g = gate(t)
  mkdirSync(join(f.dir, 'modules'), { recursive: true })
  for (const id of ['simple', 'dynamic']) {
    writeFileSync(join(f.dir, 'modules', id + '.js'), `
      import { Schema } from 'aurabot'
      ${g.source}.events++
      export const name = '脚本'
      const initial = '仅指令'
      export const config = Schema.object({
        mode: Schema.union(['仅指令', '仅中间件']).default(initial),
        ${id === 'dynamic' ? 'secret: unknownFunction(),' : ''}
      })
      export function apply() {}
    `)
  }
  await f.modules.boot()
  const scripts = f.modules.status()
  const simple = scripts.find((m) => m.id === 'simple')
  const dynamic = scripts.find((m) => m.id === 'dynamic')
  assert.equal(simple.name, '脚本')
  assert.equal(simple.defaults.mode, '仅指令')
  assert.equal(simple.settings[0].type, 'select')
  assert.equal(dynamic.configUnavailable, true)
  assert.deepEqual(dynamic.settings, [])
  assert.equal(g.state.events, 0)
})

test('boot 已完成后，在途用户模块 import 不会在卸载后启动', async (t) => {
  const f = fixture(t)
  await f.modules.boot()
  const g = gate(t)
  f.write(
    'slow-import',
    `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply(api) {
      gate.setups++
      api.setTimeout(() => gate.delayed++, 0)
      api.server.get('/late', () => ({ ok: true }))
      return {}
    }
  `,
  )
  const syncing = f.modules.sync()
  t.after(async () => {
    g.release()
    await syncing
  })
  await bounded(g.entered)
  f.modules.dispose()
  g.release()
  await bounded(syncing)
  await f.modules.sync()
  await sleep(15)
  assert.equal(g.state.setups, 0)
  assert.equal(g.state.delayed, 0)
  assert.equal(f.modules.has('slow-import'), false)
  assert.equal(f.modules.hasRoute('/aurabot/api/ext/slow-import/late'), false)
})

test('异步 setup 跨过停止或卸载后，迟到资源和 exports 都会被清理', async (t) => {
  for (const action of ['stop', 'dispose'])
    await t.test(action, async (t) => {
      const f = fixture(t)
      await f.modules.boot()
      const g = gate(t)
      f.write(
        'slow-setup',
        `
      const gate = ${g.source}
      export const name = 'slow-setup'
      export async function apply(api) {
        gate.enter()
        await gate.ready
        api.on('dispose', () => gate.cleanups++)
        api.setTimeout(() => gate.delayed++, 0)
        api.setInterval(() => gate.ticks++, 1000)
        api.server.get('/late', () => ({ ok: true }))
        api.on('late-event', () => gate.events++)
        return { dispose() { gate.disposed++ } }
      }
    `,
      )
      const interval = t.mock.method(globalThis, 'setInterval')
      const clear = t.mock.method(globalThis, 'clearInterval')
      const syncing = f.modules.sync()
      t.after(async () => {
        g.release()
        await syncing
      })
      await bounded(g.entered)
      if (action === 'dispose') f.modules.dispose()
      else f.modules.stop('slow-setup', { quiet: true })
      g.release()
      await bounded(syncing)
      f.modules.emit('late-event')
      await sleep(20)
      assert.equal(g.state.cleanups, 1, '迟到 onDispose 立即清理')
      assert.equal(g.state.disposed, 1, '迟到 setup 返回的导出也要 dispose')
      assert.equal(g.state.delayed, 0)
      assert.equal(g.state.ticks, 0)
      assert.equal(g.state.events, 0)
      assert.equal(f.modules.has('slow-setup'), false)
      assert.equal(f.modules.hasRoute('/aurabot/api/ext/slow-setup/late'), false)
      assert.equal(interval.mock.calls.length, 0)
      assert.equal(f.modules.tasks().length, 0)
      f.modules.dispose()
      assert.equal(g.state.disposed, 1, '重复卸载不会重复销毁导出')
    })
})

test('异步 setup 停止后，迟到的写操作不能发送消息或修改配置', async (t) => {
  for (const action of ['stop', 'dispose'])
    await t.test(action, async (t) => {
      const writes = []
      const hub = Object.fromEntries(
        [
          'deliver',
          'sendText',
          'sendImage',
          'sendSegments',
          'sendFile',
          'sendVoiceFile',
          'runSystemTurn',
        ].map((name) => [name, (...args) => writes.push([name, ...args])]),
      )
      const f = fixture(t, {
        core: { hub, ask: () => writes.push('ask'), onebot: { call: () => writes.push('onebot') } },
      })
      await f.modules.boot()
      const g = gate(t)
      f.write(
        'late-write',
        `
      const gate = ${g.source}
      export const name = 'late-write'
      export async function apply(api) {
        gate.enter()
        await gate.ready
        const target = { platform: 'test', botId: 'a', type: 'private', id: '1' }
        const actions = [
          () => api.broadcastTo([target], 'a'), () => api.sendTo(target, 'b'),
          () => api.platform('test').sendTo(target, api.h.image('fixture')),
          () => api.chatLog.read(target, '2026-11-27'), () => api.chatLog.append(target, 'bot', 'late'),
          () => api.root.update({ owners: [{ platform: 'qq', userId: 'changed' }] }),
          () => api.updateConfig({ secret: 'changed' }),
          () => api.ask('question'), () => api.think('prompt'), () => api.emit('probe'),
        ]
        gate.errors = []
        for (const action of actions) {
          try { await action() } catch (error) { gate.errors.push(error.message) }
        }
        return { dispose() { gate.disposed++ } }
      }
    `,
        true,
        '2.0.0-beta.20',
      )
      const syncing = f.modules.sync()
      t.after(async () => {
        g.release()
        await syncing
      })
      await bounded(g.entered)
      const before = structuredClone(f.config())
      if (action === 'stop') f.modules.stop('late-write')
      else f.modules.dispose()
      g.release()
      await bounded(syncing)
      assert.equal(g.state.errors.length, 10)
      assert.ok(g.state.errors.every((message) => message.includes('已停止')))
      assert.equal(f.warnings.filter((message) => message.includes('已停止')).length, 10)
      assert.deepEqual(writes, [])
      assert.deepEqual(f.config(), before)
      assert.equal(g.state.disposed, 1)
    })
})

test('运行和同步收尾的 ctx.root.update 合并配置，迟到的回调不得再写', async (t) => {
  const core = { hub: { subagentFor: () => {} }, setConfig: (next) => f.setConfig(next) }
  const f = fixture(t, { core })
  const initial = {
    ...f.config(),
    modules: { 'config-writer': { enabled: true } },
    owners: [{ platform: 'qq', userId: '10000002' }],
    enabled: true,
    setupDone: true,
    voice: { enabled: true, speed: 1.2 },
  }
  f.setConfig(initial)
  f.write(
    'config-writer',
    `
    export const name = 'config-writer'
      export function apply(api) {
      api.root.update({ voice: { enabled: false } })
      api.on('dispose', () => api.root.update({ voice: { enabled: true } }))
      return { write: () => api.root.update({ voice: { speed: 0.5 } }) }
    }
  `,
  )
  await f.modules.boot()
  const expected = { ...initial, voice: { ...initial.voice, enabled: false } }
  assert.deepEqual(f.config(), expected)

  const lateWrite = f.modules.use('config-writer').write
  assert.equal(f.modules.stop('config-writer'), true)
  assert.deepEqual(f.config(), initial)
  assert.throws(lateWrite, /已停止，不能调用 setConfig/)
  assert.deepEqual(f.config(), initial)
})

test('导入途中关闭模块、开启安全模式或停止模块，导入结束后不执行 setup', async (t) => {
  for (const action of ['disable', 'safeMode', 'stop'])
    await t.test(action, async (t) => {
      const f = fixture(t)
      await f.modules.boot()
      const g = gate(t)
      f.write(
        'slow-import',
        `
      const gate = ${g.source}
      gate.enter()
      await gate.ready
      export const name = 'slow-import'
      export function apply() { gate.setups++; return {} }
    `,
      )
      const syncing = f.modules.sync()
      t.after(async () => {
        g.release()
        await syncing
      })
      await bounded(g.entered)
      if (action === 'disable')
        f.setConfig({ ...f.config(), modules: { 'slow-import': { enabled: false } } })
      if (action === 'safeMode') f.setConfig({ ...f.config(), safeMode: true })
      if (action === 'stop') f.modules.stop('slow-import')

      const updated = action === 'stop' ? syncing : f.modules.sync()
      g.release()
      await bounded(Promise.all([syncing, updated]))
      assert.equal(g.state.setups, 0)
      assert.equal(f.modules.has('slow-import'), false)
    })
})

test('导入途中开启安全模式，恢复被替换的内置模块', async (t) => {
  let builtinStarts = 0
  const f = fixture(t, {
    builtins: [
      {
        id: 'slow-import',
        apply() {
          builtinStarts++
          return {}
        },
      },
    ],
  })
  await f.modules.boot()
  const g = gate(t)
  f.write(
    'slow-import',
    `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply() { gate.setups++; return {} }
  `,
  )
  const syncing = f.modules.sync()
  t.after(async () => {
    g.release()
    await syncing
  })
  await bounded(g.entered)
  f.setConfig({ ...f.config(), safeMode: true })
  const updated = f.modules.sync()
  g.release()
  await bounded(Promise.all([syncing, updated]))
  assert.equal(g.state.setups, 0)
  assert.equal(builtinStarts, 2)
  assert.equal(f.modules.running('slow-import'), 'builtin')
})

test('记录替换版本时同步开启安全模式，不执行用户模块 setup', async (t) => {
  let builtinStarts = 0
  const f = fixture(t, {
    builtins: [
      {
        id: 'safe-replace',
        apply() {
          builtinStarts++
          return {}
        },
      },
    ],
    onSetConfig: (cfg) =>
      cfg.modules?.['safe-replace']?.forkedFrom ? { ...cfg, safeMode: true } : cfg,
  })
  await f.modules.boot()
  const g = gate(t)
  f.write(
    'safe-replace',
    `
    const gate = ${g.source}
    export const name = 'safe-replace'
      export function apply() { gate.setups++; return {} }
  `,
  )
  await f.modules.sync()
  assert.equal(g.state.setups, 0)
  assert.equal(builtinStarts, 2)
  assert.equal(f.modules.running('safe-replace'), 'builtin')
})

test('导入途中配置变化，不按旧快照关闭后面的内置模块', async (t) => {
  const state = { setups: 0 }
  const f = fixture(t, {
    builtins: [
      {
        id: 'builtin-late',
        apply() {
          state.setups++
          return {}
        },
      },
    ],
  })
  await f.modules.boot()
  const g = gate(t)
  f.write(
    'slow-import',
    `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-import'
      export function apply() { return {} }
  `,
  )
  f.setConfig({
    ...f.config(),
    modules: { ...f.config().modules, 'builtin-late': { enabled: false } },
  })
  const syncing = f.modules.sync()
  t.after(async () => {
    g.release()
    await syncing
  })
  await bounded(g.entered)
  f.setConfig({ ...f.config(), modules: {} })
  const updated = f.modules.sync()
  g.release()
  await bounded(Promise.all([syncing, updated]))
  assert.equal(state.setups, 2)
  assert.equal(f.modules.running('builtin-late'), 'builtin')
})

test('聊天插件重载后同一会话能重新提示输入，卸载清空定时任务', async (t) => {
  const { registerTyping, createTyping } = await import('../../packages/modules/chat/media/typing.ts')
  const f = fixture(t, { builtins: [{ id: 'typing-probe', apply: registerTyping }] })
  let pings = 0
  const typing = createTyping({
    isDisposed: () => false,
    getConfig: () => ({ enabled: true }),
    bot: () => ({ async sendTyping() { pings++ } }),
    service: () => f.modules.services.get('chat-typing'),
  })
  const start = () => typing.startTyping('session', { kind: 'private', userId: '42' })
  await f.modules.boot()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  start()
  start()
  assert.equal(pings, 1)
  t.mock.timers.tick(15_000)
  await new Promise(setImmediate)
  assert.equal(pings, 2)
  assert.deepEqual(f.modules.tasks().map(row => row.schedule), ['15000ms'])
  f.modules.stop('typing-probe')
  assert.deepEqual(f.modules.tasks(), [])
  t.mock.timers.tick(45_000)
  await new Promise(setImmediate)
  assert.equal(pings, 2)
  t.mock.timers.reset()
  await f.modules.sync()
  start()
  assert.equal(pings, 3)
  assert.equal(f.modules.tasks().length, 1)
  typing.stopTyping('session')
  assert.deepEqual(f.modules.tasks(), [])
  start()
  typing.stopAll()
  assert.deepEqual(f.modules.tasks(), [])
})

test('Satori 适配器心跳归属插件，重载时忽略旧连接的 READY 和关闭事件', async (t) => {
  const { AdapterRegistry } = await import('../../src/core/bot/adapter/registry.ts')
  const { satoriAdapter } = await import('../../packages/adapters/satori/src/index.ts')
  const adapters = new AdapterRegistry({ bots: new BotRegistry(), log() {} })
  t.after(() => adapters.stopAll())
  const ready = { data: JSON.stringify({ op: 4, body: { logins: [{ platform: 'qq', user: { id: '42' } }] } }) }
  let socket
  class Socket {
    static OPEN = 1
    readyState = 1
    constructor() {
      socket = this
      queueMicrotask(() => this.onmessage(ready))
    }
    close() { this.readyState = 3 }
  }
  const id = 'satori-probe'
  const f = fixture(t, {
    core: { adapters },
    builtins: [{
      id,
      async apply(ctx) {
        await ctx.adapter(satoriAdapter(undefined, Socket), { platform: 'qq', endpoint: 'http://localhost' })
      },
    }],
  })
  await f.modules.boot()
  const oldReady = socket.onmessage
  const oldClose = socket.onclose
  assert.deepEqual(f.modules.tasks().map(row => row.owner), [id])
  socket.onmessage(ready)
  assert.equal(f.modules.tasks().length, 1)
  f.modules.stop(id)
  assert.deepEqual(f.modules.tasks(), [])
  await f.modules.sync()
  const current = f.modules.tasks().map(row => row.id)
  assert.equal(current.length, 1)
  oldReady(ready)
  oldClose({ code: 1006 })
  assert.deepEqual(f.modules.tasks().map(row => row.id), current)
  f.modules.stop(id)
  assert.deepEqual(f.modules.tasks(), [])
})

test('旧实例清理时启动同名新实例，路由和监听器仍属于新实例', async (t) => {
  let f
  let starts = 0
  const events = []
  const builtin = {
    id: 'same-id',
    apply(api) {
      const instance = ++starts
      api.server.get('/probe', () => ({ instance }))
      api.on('probe', () => events.push(instance))
      if (instance === 1)
        api.on('dispose', () => {
          f.modules.sync()
        })
      return {}
    },
  }
  f = fixture(t, { builtins: [builtin] })
  await f.modules.boot()
  f.modules.stop('same-id')

  assert.equal(starts, 1)
  await f.modules.sync()
  assert.equal(starts, 2)
  assert.deepEqual(await f.modules.handle('/aurabot/api/probe'), { instance: 2 })
  f.modules.emit('probe')
  assert.deepEqual(events, [2])
})

test('boot 等待内置插件时卸载，不覆盖新实例全局对象、不启动 watcher', async (t) => {
  const f = fixture(t)
  const interval = t.mock.method(globalThis, 'setInterval')
  const booting = f.modules.boot()
  f.modules.dispose()
  const newer = { modules: {}, marker: 'newer-instance' }
  globalThis.aurabot = newer
  await bounded(booting)
  assert.equal(globalThis.aurabot, newer)
  assert.equal(interval.mock.calls.length, 0)
})

test('boot 等待用户 import 时卸载，完成后不启动 watcher、不覆盖新实例', async (t) => {
  const f = fixture(t)
  const g = gate(t)
  f.write(
    'slow-boot',
    `
    const gate = ${g.source}
    gate.enter()
    await gate.ready
    export const name = 'slow-boot'
      export function apply() { gate.setups++; return {} }
  `,
  )
  const interval = t.mock.method(globalThis, 'setInterval')
  const booting = f.modules.boot()
  t.after(async () => {
    g.release()
    await booting
  })
  await bounded(g.entered)
  f.modules.dispose()
  const newer = { modules: {}, marker: 'newer-instance' }
  globalThis.aurabot = newer
  g.release()
  await bounded(booting)
  assert.equal(globalThis.aurabot, newer)
  assert.equal(g.state.setups, 0)
  assert.equal(interval.mock.calls.length, 0)
  assert.equal(f.modules.has('slow-boot'), false)
})

test('异步清理拒绝被处理，正常和迟到清理均不影响其他资源', async (t) => {
  for (const late of [false, true])
    await t.test(late ? '迟到导出' : '正常导出', async (t) => {
      const f = fixture(t)
      await f.modules.boot()
      const g = gate(t)
      const unhandled = []
      const onUnhandled = (error) => unhandled.push(error)
      process.on('unhandledRejection', onUnhandled)
      t.after(() => process.off('unhandledRejection', onUnhandled))
      f.write(
        'async-cleanup',
        `
      const gate = ${g.source}
      export const name = 'async-cleanup'
      export async function apply(api) {
        ${late ? 'gate.enter(); await gate.ready' : ''}
        api.on('dispose', () => gate.events++)
        api.on('dispose', async () => {
          gate.cleanups++
          await Promise.resolve()
          throw new Error('expected async callback rejection')
        })
        api.server.get('/cleanup', () => ({ ok: true }))
        return { async dispose() {
          gate.disposed++
          await Promise.resolve()
          throw new Error('expected async cleanup rejection')
        } }
      }
    `,
      )
      const syncing = f.modules.sync()
      t.after(async () => {
        g.release()
        await syncing
      })
      if (late) await bounded(g.entered)
      else await bounded(syncing)
      assert.equal(f.modules.dispose(), undefined, '卸载接口保持同步')
      const shutdown = f.modules.shutdown()
      g.release()
      await bounded(shutdown)
      assert.equal(g.state.disposed, 1)
      assert.equal(g.state.cleanups, 1, '其他清理函数照常执行')
      assert.equal(g.state.events, 1, '单项失败不影响其余清理')
      assert.equal(f.modules.hasRoute('/aurabot/api/ext/async-cleanup/cleanup'), false)
      assert.equal(f.modules.has('async-cleanup'), false)
      assert.deepEqual(unhandled, [], '异步 dispose 错误不会成为未处理拒绝')
      assert.equal(
        f.warnings.filter((text) => text.includes('expected async callback rejection')).length,
        1,
      )
      assert.equal(
        f.warnings.filter((text) => text.includes('expected async cleanup rejection')).length,
        1,
      )
    })
})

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
  assert.equal(typeof new Function('React', panel)({}), 'function')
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
