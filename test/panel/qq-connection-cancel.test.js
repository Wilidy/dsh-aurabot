import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registerConnectionRoutes } from '../../packages/app/panel/platform/connect.ts'
import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'

const id = 'adapter-qq-official'
const requestId = 'b'.repeat(32)
const credentials = { appId: '3571', clientSecret: 'test-only' }

function fixture({ copy = false } = {}) {
  const second = randomUUID()
  const instance = copy ? id + '@' + second : id
  let cfg = normalize({
    canvasInitialized: true,
    modules: { [id]: { enabled: copy, baseEnabled: copy, instanceBotIds: copy ? [id, instance] : [id] } },
    ext: { [id]: copy ? { appId: '100', clientSecret: 'keep', instances: [
      { id: second, detached: true, enabled: false, config: {} },
    ] } : {} },
  })
  const main = randomUUID()
  const entries = [{ id, uuid: main }]
  if (copy) entries.push({ id, uuid: second, instance: second })
  let tree = bindInstances(emptyTree(), entries)
  const reserved = { id: copy ? second : main, groupId: tree.rootId }
  tree.instances.find(row => row.id === reserved.id).enabled = false
  const routes = new Map()
  const adapter = {
    id, reusable: true, platforms: ['qq'],
    fields: [{ key: 'appId', type: 'text' }, { key: 'clientSecret', type: 'password' }],
    validate: cfg => ({ ok: !!cfg.appId && !!cfg.clientSecret }),
    normalize: (_old, next) => next,
  }
  const disposed = []
  let completeScan
  const connections = registerConnectionRoutes({
    readTree: () => tree,
    http: { route: (path, fn) => routes.set(path, fn), readBody: req => req.body },
    notRainMeow: {},
    biliScans: {},
    qqScans: {
      start: (_id, callback) => { completeScan = callback; return 'ticket' },
      credentials: () => credentials,
    },
    adapterRegistry: { connections: () => [] },
    mods: {
      fields: new Map(), adapterCatalog: { list: () => [adapter], resolve: () => adapter },
      navigationRevision: () => 1, failedAdapters: () => [], sync: async () => {},
      disposeBotScopes: ({ adapterInstance }) => disposed.push(adapterInstance),
    },
    getConfig: () => cfg,
    setConfig: next => {
      cfg = next
      tree = bindInstances(tree, entries.filter(row =>
        cfg.modules[id]?.instanceBotIds?.includes(row.instance ? id + '@' + row.instance : id)))
    },
  })
  const post = (path, body) => routes.get(path)({ method: 'POST', body: { reserved, requestId, ...body } })
  return {
    current: () => cfg, connections, disposed, instance,
    start: () => post('/panel/qq-official/scan', { action: 'start' }),
    complete: () => completeScan('ticket'),
    connect: settings => post('/panel/connect', { adapterId: id, platform: 'qq', phase: 'connect', newAccount: true, settings }),
    cancel: () => post('/panel/connect/remove', { instance }),
  }
}

test('未扫码或手填校验失败时取消，移除预留入口，过期二维码不能重建', async () => {
  const ui = fixture()
  assert.equal((await ui.start()).ok, true)
  assert.equal((await ui.connect({ appId: 'bad' })).ok, false)
  assert.equal((await ui.cancel()).ok, true)
  assert.equal((await ui.complete()).ok, false)
  assert.deepEqual(ui.connections(), [])
  assert.deepEqual(ui.disposed, [])
  assert.equal(ui.current().modules[id], undefined)
  assert.equal((await ui.cancel()).ok, true)
})

test('手填已经提交但未绑定主人时取消，移除当前连接及配置', async () => {
  const ui = fixture()
  const result = await ui.connect(credentials)
  assert.ok(result.ok, result.message)
  assert.equal(result.instance, id)
  assert.equal((await ui.cancel()).ok, true)
  assert.equal(ui.current().ext[id], undefined)
  assert.deepEqual(ui.disposed, [id])
  assert.deepEqual(ui.connections(), [])
})

test('取消请求迟于主人绑定时不移除连接、密钥或绑定信息', async () => {
  const ui = fixture()
  assert.equal((await ui.connect(credentials)).ok, true)
  ui.current().owners.push({ platform: 'qq', botId: ui.instance, userId: 'owner', role: 5 })
  assert.deepEqual(await ui.cancel(), { ok: true, bound: true })
  assert.equal(ui.current().ext[id].appId, credentials.appId)
  assert.equal(ui.current().ext[id].clientSecret, credentials.clientSecret)
  assert.equal(ui.current().owners[0].botId, ui.instance)
  assert.deepEqual(ui.disposed, [])
})

test('第二份 QQ 扫码通过后取消，保留主账号的凭据和配置', async () => {
  const ui = fixture({ copy: true })
  await ui.start()
  const result = await ui.complete()
  assert.ok(result.ok, result.message)
  assert.equal(result.instance, ui.instance)
  const removed = await ui.cancel()
  assert.ok(removed.ok, removed.message)
  assert.deepEqual(ui.connections().map(row => row.instance), [id])
  assert.deepEqual(ui.disposed, [ui.instance])
  assert.equal(ui.current().ext[id].clientSecret, 'keep')
  assert.equal((await ui.complete()).ok, false)
})
