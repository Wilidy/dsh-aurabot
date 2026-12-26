import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'
import { hostCtx } from '../helpers/chat-facade.js'
import { normalize, publicConfig, mergeFromPanel } from '../../src/core/config/index.ts'
import { accountState } from '../../src/core/module/context/bot-scope.ts'
import { botKey } from '../../src/core/bot/instance/registry.ts'
import { readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { Schema } from '../../src/core/config/shape/schema.ts'
import { createModules } from '../../src/core/module/index.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'
import { registerConfigRoutes } from '../../packages/app/panel/system/config.ts'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import * as voiceMod from '../../packages/modules/voice/index.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'
import { apply as applyMemory } from '../../packages/modules/memory/index.ts'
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

test('共享同一人格的两个 bot：Voice 队列、Mood 状态文件、Memory 分库全面隔离', async (t) => {
  const botA = { platform: 'qq', botId: '60001', adapterInstance: 'adapter-onebot' }
  const botB = { platform: 'qq', botId: '60002', adapterInstance: 'adapter-onebot@b' }
  const keyA = botKey(botA.platform, botA.botId)

  const localCalls = []
  const f = makeKernelFixture(t, {
    builtins: [
      {
        id: 'fake-local',
        name: 'Fake Local',
        apply(ctx) {
          ctx.provide('local-scripts', {
            active: (name) => name === 'tts',
            async call(_name, payload) {
              localCalls.push(payload)
              const targetDir = ctx.tempDir('fake-tts')
              mkdirSync(targetDir, { recursive: true })
              const file = join(
                targetDir,
                `${payload.bot?.botId || 'default'}-${localCalls.length}.wav`,
              )
              writeFileSync(file, Buffer.from('RIFF0000WAVEfmt '))
              return { file }
            },
          })
        },
      },
      { ...voiceMod, id: 'voice' },
      { ...moodMod, id: 'mood' },
    ],
    initialConfig: {
      voice: { enabled: true, engine: 'edge', voice: 'zh-CN-XiaoyiNeural' },
      mood: { enabled: true },
      persona: {
        active: 'shared-persona',
        bindings: [
          { platform: 'qq', botId: '60001', persona: 'shared-persona' },
          { platform: 'qq', botId: '60002', persona: 'shared-persona' },
        ],
      },
      botOverrides: {
        voice: {
          [keyA]: {
            adapterInstance: botA.adapterInstance,
            platform: botA.platform,
            botId: botA.botId,
            config: { voice: 'zh-CN-YunxiNeural' },
          },
        },
      },
    },
  })
  await f.modules.boot()

  const voiceSvc = f.modules.use('voice')
  const [resA, resB] = await Promise.all([
    voiceSvc.speak('你好A', { bot: botA }),
    voiceSvc.speak('你好B', { bot: botB }),
  ])
  assert.equal(resA.engine, 'local')
  assert.equal(resB.engine, 'local')
  assert.equal(localCalls.length, 2)
  assert.deepEqual(localCalls.map((c) => c.bot?.botId).sort(), ['60001', '60002'])
  assert.equal(f.getConfig().voice.voice, 'zh-CN-XiaoyiNeural')

  const moodSvc = f.modules.use('mood')
  moodSvc.nudge(25, 'botA 收到礼物', '', botA)
  moodSvc.nudge(-30, 'botB 淋雨了', '', botB)
  assert.ok(moodSvc.current(botA) > moodSvc.current(botB))
  assert.equal(moodSvc.state(botA).reason, 'botA 收到礼物')
  assert.equal(moodSvc.state(botB).reason, 'botB 淋雨了')

  const db = await testDatabase(t)
  const memCfg = normalize({
    owners: [{ platform: 'qq', botId: '60001', userId: '90001' }],
    memory: { enabled: true, dailyConsolidate: false },
  })
  const routes = new Map()
  const memSvc = await applyMemory(
    {
      ...hostCtx({ hub: {} }),
      database: db,
      dataDir: (...parts) => {
        const p = join(f.dir, 'modules-data', 'memory', ...parts)
        mkdirSync(p, { recursive: true })
        return p
      },
      config: memCfg.memory,
      root: { config: memCfg, read: () => memCfg },
      logger: silent,
      harness: {},
      tool() {},
      on() {},
      setInterval() {},
      prompt: { section() {}, context() {}, append() {} },
      provide() {},
      private: () => ({
        command: () => ({
          alias() {
            return this
          },
          description() {
            return this
          },
          action() {
            return this
          },
        }),
        middleware() {},
      }),
      server: {
        get: (p, fn) => routes.set(`GET ${p}`, fn),
        post: (p, fn) => routes.set(`POST ${p}`, fn),
        body: async (req) => req.body || {},
        query: (req) => req.query || {},
      },
    },
    {},
  )

  const addRoute = routes.get('POST /memory/add')
  const listRoute = routes.get('GET /memories')
  assert.ok(addRoute && listRoute)

  await addRoute({
    body: { text: 'botA 记住主人喜欢红茶', about: '90001' },
    query: { platform: 'qq', botId: '60001' },
  })
  await addRoute({
    body: { text: 'botB 记住主人喜欢冰美式', about: '90001' },
    query: { platform: 'qq', botId: '60002' },
  })

  const listA = await listRoute({ query: { platform: 'qq', botId: '60001' } })
  const listB = await listRoute({ query: { platform: 'qq', botId: '60002' } })
  assert.ok(listA.items.some((item) => item.text.includes('红茶')))
  assert.ok(!listA.items.some((item) => item.text.includes('冰美式')))
  assert.ok(listB.items.some((item) => item.text.includes('冰美式')))
  assert.ok(!listB.items.some((item) => item.text.includes('红茶')))

  memSvc.close?.()
})

test('同一插件的中间件、指令、事件和工具始终读实例配置，不受旧账号值影响', async t => {
  const defaultTpl =
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1&autoplay=true'
  const qqTpl = '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid={{BV}}&p=1'

  const offlineQqKey = botKey('qq', 'adapter-onebot')
  const pipeline = new Pipeline({ commandPrefixes: ['/'] })
  const eventSeen = []

  const f = makeKernelFixture(t, {
    core: {
      pipeline,
      adapters: {
        instanceOf(platform, botId) {
          if (platform === 'qq' && botId === '10001') return 'adapter-onebot'
          if (platform === 'telegram' && botId === 'tg-bot-1') return 'adapter-telegram'
          return undefined
        },
      },
    },
    builtins: [
      {
        id: 'bv-parse',
        name: 'BV 号解析',
        config: Schema.object({
          mode: Schema.union(['仅指令', '仅中间件', '指令加中间件']).default('指令加中间件'),
          command: Schema.string().default('bv'),
          template: Schema.string().default(defaultTpl),
        }),
        apply(ctx, settings) {
          const reply = (id) => (settings.template || defaultTpl).replaceAll('{{BV}}', id)
          ctx.middleware(async (session, next) => {
            const m = /\b(BV[0-9A-Za-z]{10})\b/.exec(String(session.content || ''))
            if (!m) return next()
            await session.send(reply(m[1]))
          })
          ctx.command('bv <id:string>').action(async ({ session }, value) => {
            await session.send(reply(String(value || '')))
          })
          ctx.on('demo/ping', (session) => {
            eventSeen.push({ platform: session.platform, tpl: ctx.config.template })
          })
          ctx.tool(
            () => ({
              name: 'bv_inspect_tpl',
              description: 'inspect active bot template',
              parameters: { type: 'object', properties: {} },
              execute: async () => ctx.config.template,
            }),
            ['bv_inspect_tpl'],
          )
        },
      },
    ],
    initialConfig: {
      ext: {
        'bv-parse': { mode: '指令加中间件', command: 'bv', template: defaultTpl },
      },
      botOverrides: {
        'bv-parse': {
          [offlineQqKey]: {
            adapterInstance: 'adapter-onebot',
            platform: 'qq',
            botId: 'adapter-onebot',
            config: { template: qqTpl },
          },
        },
      },
    },
  })
  await f.modules.boot()

  const sentQq = []
  const sentTg = []
  const qqSession = {
    platform: 'qq',
    selfId: '10001',
    bot: { platform: 'qq', id: '10001', selfId: '10001' },
    type: 'private',
    userId: 'u1',
    channelId: 'c1',
    content: '看看 BV1xx411c7mD',
    authority: 1,
    async send(msg) {
      sentQq.push(String(msg))
    },
  }
  const tgSession = {
    platform: 'telegram',
    selfId: 'tg-bot-1',
    bot: { platform: 'telegram', id: 'tg-bot-1', selfId: 'tg-bot-1' },
    type: 'private',
    userId: 'u2',
    channelId: 'c2',
    content: '看看 BV1xx411c7mD',
    authority: 1,
    async send(msg) {
      sentTg.push(String(msg))
    },
  }

  await pipeline.dispatch(qqSession)
  await pipeline.dispatch(tgSession)
  assert.equal(
    sentQq[0],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1&autoplay=true',
  )
  assert.equal(
    sentTg[0],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1xx411c7mD&p=1&autoplay=true',
  )

  await pipeline.execute(qqSession, 'bv BV1AB411c7mD')
  await pipeline.execute(tgSession, 'bv BV1AB411c7mD')
  assert.equal(
    sentQq[1],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1&autoplay=true',
  )
  assert.equal(
    sentTg[1],
    '点击播放喵：bilibili.com/blackboard/webplayer/mbplayer.html?bvid=BV1AB411c7mD&p=1&autoplay=true',
  )

  f.modules.emit('demo/ping', qqSession)
  f.modules.emit('demo/ping', tgSession)
  assert.deepEqual(eventSeen, [
    { platform: 'qq', tpl: defaultTpl },
    { platform: 'telegram', tpl: defaultTpl },
  ])

  const [qqTool] = f.modules.buildTools({ target: { platform: 'qq', botId: '10001' } })
  const [tgTool] = f.modules.buildTools({ target: { platform: 'telegram', botId: 'tg-bot-1' } })
  assert.equal(await qqTool.execute({}), defaultTpl)
  assert.equal(await tgTool.execute({}), defaultTpl)
})

test('登录与人格分区在重启后保持独立，隐私请求覆盖同账号未打开的人格', async t => {
  const f = makeKernelFixture(t)
  const database = await testDatabase(t)
  const ref = { platform: 'qq', botId: 'work' }
  const bot = { id: ref.botId, platform: ref.platform, selfId: 'first', status: 'online' }
  const userId = '10002'
  const chat = { kind: 'private', chatId: 'private:10002#qq/work', userId }
  const cfg = normalize({ persona: { current: 'fish' }, memory: { enabled: true } })
  const services = new Map()
  const dataDir = (...parts) => {
    const path = join(f.dir, 'memory', ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const start = async () => {
    const callbacks = []
    const svc = await applyMemory({
      ...hostCtx({ hub: {}, bots: { get: () => bot, list: () => [bot] } }),
      database, dataDir, config: cfg.memory, root: { config: cfg }, logger: silent, harness: {},
      provide(name, service) { services.set(name, service) },
      on(event, cb) { if (event === 'dispose') callbacks.push(cb) },
      tool() {}, setInterval() {}, prompt: { section() {}, context() {}, append() {} },
      private: () => ({ command() { return this }, alias() { return this },
        description() { return this }, action() {}, middleware() {} }),
      server: { get() {}, post() {} },
    }, {})
    return { svc, close: () => callbacks.reverse().forEach(cb => cb()) }
  }
  let instance = await start()
  const store = () => instance.svc.forBot(ref)
  const add = text => store().add({ text, about: userId, source: 'panel', chatId: chat.chatId })
  const current = () => store().list('').filter(item => !item.invalidAt).map(item => item.text)
  await add('我喜欢乌龙茶')
  cfg.persona.current = 'music'
  assert.deepEqual(current(), [])
  await add('我喜欢乌龙茶和音乐')
  bot.selfId = 'other'
  assert.deepEqual(current(), [])
  await add('另一个账号的乌龙茶')
  instance.close()
  bot.selfId = 'first'
  cfg.persona.current = 'fish'
  instance = await start()
  t.after(() => instance.close())
  assert.deepEqual(current(), ['我喜欢乌龙茶'])
  await instance.svc.handleCommand(chat, '忘掉乌龙茶', true)
  assert.deepEqual(current(), [])
  cfg.persona.current = 'music'
  assert.deepEqual(current(), [])
  bot.selfId = 'other'
  assert.deepEqual(current(), ['另一个账号的乌龙茶'])
  cfg.memory.enabled = false
  assert.equal((await add('不应保存的新事实')).ok, false)
  assert.equal(services.get('group-activity').brief(chat.chatId, 'other', 'fish'), '')
})
