import { registerOverridesTests } from './bot-scoped-plugin-overrides.cases.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize, publicConfig, mergeFromPanel } from '../../src/core/config/index.ts'
import { accountState } from '../../src/core/module/context/bot-scope.ts'
import { botKey } from '../../src/core/bot/instance/registry.ts'
import { readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { createModules } from '../../src/core/module/index.ts'
import { registerConfigRoutes } from '../../packages/app/panel/system/config.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import * as voiceMod from '../../packages/modules/voice/index.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'

const silent = { info() {}, debug() {}, warn() {}, error() {} }

function makeHttpMock() {
  const routes = new Map()
  return {
    routes,
    route(path, fn) {
      routes.set(path, fn)
    },
    get(path, fn) {
      routes.set(`GET ${path}`, fn)
      routes.set(path, fn)
    },
    post(path, fn) {
      routes.set(`POST ${path}`, fn)
      routes.set(path, fn)
    },
    readBody: async (req) => req?.body ?? {},
    body: async (req) => req?.body ?? {},
    query: (req) => req?.query ?? {},
    async call(path, { method = 'POST', body = {}, query = {} } = {}) {
      const fn = routes.get(`${method} ${path}`) || routes.get(path)
      assert.ok(fn, `route not registered: ${method} ${path}`)
      return fn({ method, body, query }, { once() {} })
    },
  }
}

function makeKernelFixture(t, { builtins = [], initialConfig = {}, core = {} } = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-bot-scope-'))
  const previousDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let cfg = normalize({
    enabled: true,
    ...initialConfig,
    modules: {
      ...Object.fromEntries(builtins.map((def) => [def.id, { enabled: true }])),
      ...(initialConfig.modules || {}),
    },
  })
  const modules = createModules({
    ctx: {},
    core,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = normalize(next)
    },
    logger: { child: () => silent },
    version: 'test',
    builtins,
  })
  t.after(() => {
    modules.dispose()
    if (previousDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previousDir
    cleanupDir(dir)
  })
  return {
    dir,
    modules,
    getConfig: () => cfg,
    setConfig: (next) => {
      cfg = normalize(next)
    },
  }
}

test('覆盖配置不进入实例文件，重排同名插件的实例后各自保留密钥', t => {
  makeKernelFixture(t)
  const schemas = new Map([['example', [
    { key: 'endpoint', type: 'text' },
    { key: 'apiKey', type: 'password' },
  ]]])
  const legacy = {
    runtimeProfiles: [{ bindings: null }],
    botOverrides: { example: { stale: { config: { apiKey: 'obsolete-secret' } } } },
  }
  const initial = normalize({
    ...legacy,
    ext: { example: {
      apiKey: 'base-secret',
      instances: ['a', 'b'].map(id => ({ id, detached: true, config: { endpoint: id, apiKey: id + '-secret' } })),
    } },
  })
  assert.equal(initial.botOverrides, undefined)
  assert.equal(initial.runtimeProfiles, undefined)
  const form = publicConfig({ ...initial, ...legacy }, schemas)
  assert.ok(!JSON.stringify(form).includes('-secret'))
  const copies = form.ext.example.instances.reverse()
  assert.ok(copies.every(item => item.config.apiKeySet && !item.config.apiKey))
  copies[0].config.endpoint = 'updated'
  const edited = mergeFromPanel(initial, { ext: form.ext }, schemas)
  writeSettings({ ...edited, ...legacy }, {})
  const stored = readSettings()
  assert.equal(stored.runtimeProfiles, undefined)
  assert.equal(stored.botOverrides, undefined)
  assert.equal(stored.ext.example.apiKey, 'base-secret')
  assert.deepEqual(stored.ext.example.instances.map(row => [row.id, row.config.endpoint, row.config.apiKey]),
    [['b', 'updated', 'b-secret'], ['a', 'a', 'a-secret']])
})

test('内置账号资源并发运行时隔离：独立队列、状态、目录与作用域释放互不串扰', async (t) => {
  let capturedCtx
  const pluginConfig = Schema.object({
    prefix: Schema.string().default('default'),
    delayMs: Schema.number().default(10),
  })
  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'voice',
        name: 'Worker',
        config: pluginConfig,
        apply(ctx) {
          capturedCtx = ctx
        },
      },
    ],
    initialConfig: {
      ext: { voice: { prefix: 'shared', delayMs: 5 } },
    },
  })
  await f.modules.boot()
  assert.ok(capturedCtx)

  const botA = { platform: 'qq', botId: '30001', adapterInstance: 'adapter-onebot' }
  const botB = { platform: 'qq', botId: '30002', adapterInstance: 'adapter-onebot@b' }
  for (const key of ['configForBot', 'forBot', 'botScope', 'botScopes', 'disposeBotScope'])
    assert.equal(key in capturedCtx, false)
  const state = accountState(capturedCtx)
  const scopeA = state.botScope(botA)
  const scopeB = state.botScope(botB)
  assert.notEqual(scopeA.dataDir(), scopeB.dataDir())
  assert.notEqual(scopeA.tempDir(), scopeB.tempDir())

  const failure = new Error('tts failed')
  await assert.rejects(
    scopeA.enqueue(() => Promise.reject(failure), { queue: 'tts' }),
    (error) => error === failure,
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await scopeA.enqueue(() => 'recovered', { queue: 'tts' }), 'recovered')

  const disposed = []
  const stateA = state.forBot(botA, () => ({ owner: 'A', hits: 0 }), {
    key: 'bucket',
    dispose: (s) => disposed.push(s.owner),
  })
  const stateB = state.forBot(botB, () => ({ owner: 'B', hits: 0 }), {
    key: 'bucket',
    dispose: (s) => disposed.push(s.owner),
  })
  assert.notEqual(stateA, stateB)

  const timeline = []
  await Promise.all([
    scopeA.enqueue(
      async () => {
        timeline.push('A1-start')
        await delay(35)
        stateA.hits += 1
        timeline.push('A1-end')
      },
      { queue: 'work' },
    ),
    scopeA.enqueue(
      async () => {
        timeline.push('A2-start')
        stateA.hits += 1
        timeline.push('A2-end')
      },
      { queue: 'work' },
    ),
    scopeB.enqueue(
      async () => {
        timeline.push('B1-start')
        await delay(5)
        stateB.hits += 1
        timeline.push('B1-end')
      },
      { queue: 'work' },
    ),
  ])

  assert.equal(stateA.hits, 2)
  assert.equal(stateB.hits, 1)
  assert.ok(timeline.indexOf('A1-end') < timeline.indexOf('A2-start'), '同一 bot 队列应串行')
  assert.ok(timeline.indexOf('B1-end') < timeline.indexOf('A1-end'), '不同 bot 队列应并发互不阻塞')

  f.modules.disposeBotScopes({ adapterInstance: 'adapter-onebot' })
  assert.equal(scopeA.signal.aborted, true)
  assert.equal(scopeB.signal.aborted, false)
  assert.deepEqual(disposed, ['A'])
})

test('内置核心模块锁定不可关闭/卸载，旧版覆盖请求不能修改插件配置', async (t) => {
  const adapterConfig = Schema.object({ token: Schema.string().default('') })
  const f = makeKernelFixture(t, {
    builtins: [
      { ...voiceMod, id: 'voice' },
      { ...moodMod, id: 'mood' },
      { id: 'memory', name: '记忆', apply() {} },
      { id: 'chat-tools', name: '聊天工具', apply() {} },
      { id: 'image-recovery', name: '识图恢复', apply() {} },
      {
        id: 'adapter-demo',
        name: '示例适配器',
        kind: 'adapter',
        config: adapterConfig,
        apply() {},
      },
    ],
  })
  await f.modules.boot()

  const statuses = f.modules.status()
  for (const id of ['chat-tools', 'image-recovery']) {
    const row = statuses.find((item) => item.id === id)
    assert.equal(row?.locked, true, `${id} 应标记为锁定核心模块`)
    assert.equal(f.modules.isCoreModule(id), true)
    const uninstallRes = await f.modules.setBuiltinInstalled(id, false)
    assert.equal(uninstallRes.ok, false, `${id} 不应允许卸载`)
  }
  assert.equal(
    f.modules.builtinInventory().some((item) => ['mood', 'memory'].includes(item.id)),
    true,
  )

  const http = makeHttpMock()
  registerConfigRoutes({
    bootId: 'boot-1',
    archiveSessions: async () => {},
    resumeSessions: () => {},
    http,
    getConfig: f.getConfig,
    setConfig: f.setConfig,
    mods: f.modules,
    log: silent,
    hub: { setConfig() {} },
    overview: () => ({ ok: true }),
    connections: () => [],
  })

  assert.equal(f.modules.isCoreModule('voice'), false)
  const toggleVoice = (enabled) => http.call('/save', { body: { modules: { voice: { enabled } } } })
  assert.equal((await toggleVoice(false)).ok, true)
  assert.equal((await toggleVoice(true)).ok, true)
  for (const id of ['chat-tools', 'image-recovery']) {
    const res = await http.call('/save', { body: { modules: { [id]: { enabled: false } } } })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'core_module_locked', `${id} 关闭请求应被拒绝`)
  }

  const key = botKey('qq', '40001')
  const adapterRes = await http.call('/save', {
    body: {
      botOverrides: {
        'adapter-demo': {
          [key]: {
            adapterInstance: 'adapter-demo',
            platform: 'qq',
            botId: '40001',
            config: { token: 'abc' },
          },
        },
      },
    },
  })
  assert.equal(adapterRes.ok, false)
  assert.equal(adapterRes.code, 'retired_settings')
  const old = await http.call('/save', { body: { runtimeProfiles: [], voice: { enabled: false } } })
  assert.equal(old.code, 'retired_settings')
  assert.equal(f.getConfig().botOverrides, undefined)
})

test('适配器生命周期绑定：停用时保留账号状态，删除时只释放对应实例资源', async (t) => {
  let workerCtx
  let adapterInstancesSeen = []

  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'adapter-demo',
        name: '示例适配器',
        kind: 'adapter',
        reusable: true,
        config: Schema.object({ label: Schema.string().default('base') }),
        apply(_ctx, cfg) {
          adapterInstancesSeen.push(cfg?.label || 'base')
        },
      },
      {
        id: 'voice',
        name: 'Worker',
        config: Schema.object({ tag: Schema.string().default('default') }),
        apply(ctx) {
          workerCtx = ctx
        },
      },
    ],
    initialConfig: {
      ext: {
        'adapter-demo': {
          label: 'main',
          instances: [{ id: 'sub', label: 'secondary', config: { label: 'sub' } }],
        },
      },
    },
  })
  await f.modules.boot()
  assert.deepEqual(adapterInstancesSeen.sort(), ['main', 'sub'])

  const scopeA = accountState(workerCtx).botScope({
    platform: 'qq',
    botId: '50001',
    adapterInstance: 'adapter-demo',
  })
  const scopeB = accountState(workerCtx).botScope({
    platform: 'qq',
    botId: '50002',
    adapterInstance: 'adapter-demo@sub',
  })

  f.setConfig({
    ...f.getConfig(),
    modules: { ...f.getConfig().modules, 'adapter-demo': { enabled: false } },
  })
  await f.modules.sync()
  assert.equal(scopeA.signal.aborted, false)
  assert.equal(scopeB.signal.aborted, false)

  f.setConfig({
    ...f.getConfig(),
    modules: { ...f.getConfig().modules, 'adapter-demo': { enabled: true } },
  })
  await f.modules.sync()

  const http = makeHttpMock()
  registerConnectionRoutes({
    http,
    getConfig: f.getConfig,
    setConfig: f.setConfig,
    mods: f.modules,
    adapterRegistry: {
      connections: () => [
        { instance: 'adapter-demo', platform: 'qq', id: '50001', status: 'offline' },
        { instance: 'adapter-demo@sub', platform: 'qq', id: '50002', status: 'offline' },
      ],
    },
    onReloadError: () => {},
  })

  const removeRes = await http.call('/panel/connect/remove', {
    body: { instance: 'adapter-demo@sub' },
  })
  assert.equal(removeRes.ok, true)
  assert.equal(scopeA.signal.aborted, false)
  assert.equal(scopeB.signal.aborted, true)
})

registerOverridesTests({ makeKernelFixture, silent })
