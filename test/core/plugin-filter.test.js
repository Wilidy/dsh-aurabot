import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'
import { namedModuleDef } from '../../src/core/module/loader.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'

test('旧逐插件过滤配置和模块开关均不再参与 Canvas', () => {
  assert.equal(Object.hasOwn(normalize({ pluginFilters: { demo: {} } }), 'pluginFilters'), false)
  assert.equal(namedModuleDef({ name: 'demo', filter: false, apply() {} })?.filter, undefined)
})

test('社区插件 ctx.middleware / ctx.command / ctx.on(message) 仍检查插件声明的平台', async () => {
  const pipeline = new Pipeline()
  const listeners = new Map()
  const hits = []
  const api = {
    id: 'demo',
    version: '1.0.0',
    apiVersion: 3,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    core: {},
    dsh: {},
    settings: () => ({}),
    saveSettings: () => ({}),
    setConfig() {},
    config: () => ({}),
    use: () => null,
    lazy: () => ({}),
    has: () => false,
    defineTool: (s) => s,
    tool: () => () => {},
    on: (ev, fn) => {
      const list = listeners.get(ev) || []
      list.push(fn)
      listeners.set(ev, list)
      return () => {}
    },
    emit() {},
    every: () => () => {},
    later: () => () => {},
    onDispose: () => () => {},
    context: () => () => {},
    rule: () => () => {},
    tempDir: () => '',
    dataDir: () => '',
    proactive: {},
    ask: async () => {},
    think: async () => '',
    thinkCooldown: () => null,
    chatLog: {},
    http: {
      body: async () => ({}),
      raw: async () => Buffer.alloc(0),
      query: () => ({}),
      send() {},
    },
    media: { download: async () => Buffer.alloc(0) },
    turnFromOwner: () => false,
    text: {},
    route: () => () => {},
  }

  const ctx = await createPluginContext(api, {
    pipeline,
    sessionFilter: session => session.platform === 'sandbox',
  })
  ctx.middleware((session, next) => {
    hits.push('mw:' + session.userId)
    return next()
  })
  ctx.command('hello').action(({ session }) => {
    hits.push('cmd:' + session.userId)
  })
  ctx.on('message', (session) => {
    hits.push('evt:' + session.userId)
  })

  const emitMessage = (session) => {
    for (const fn of listeners.get('message') || []) fn(session)
  }

  const guest = { content: '/hello', platform: 'qq', userId: 'guest', authority: 1 }
  emitMessage(guest)
  await pipeline.dispatch(guest)
  assert.deepEqual(hits, [])

  const vip = { content: '/hello', platform: 'sandbox', userId: 'vip', authority: 1 }
  emitMessage(vip)
  await pipeline.dispatch(vip)
  assert.deepEqual(hits, ['evt:vip', 'cmd:vip'])

  await pipeline.dispatch({ content: 'plain text', platform: 'sandbox', userId: 'vip', authority: 1 })
  assert.deepEqual(hits, ['evt:vip', 'cmd:vip', 'mw:vip'])
})
