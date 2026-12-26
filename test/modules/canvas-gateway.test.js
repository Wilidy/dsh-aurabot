import { createBackup, stageRestore, pendingRestore } from '../../packages/app/backup/backup.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'

async function tunnel(t, gateway) {
  const server = createServer()
  const connections = new Set()
  let count = 0
  server.on('connect', (req, socket, head) => {
    if (req.url !== '127.0.0.1:' + gateway.port) return socket.destroy()
    count++
    connections.add(socket)
    const target = connect(gateway.port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) target.write(head)
      target.pipe(socket).pipe(target)
    })
    socket.on('error', () => socket.destroy())
    target.on('error', () => socket.destroy())
    socket.on('close', () => {
      connections.delete(socket)
      target.destroy()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const cut = () => { for (const socket of connections) socket.destroy() }
  t.after(() => { cut(); server.close() })
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    count: () => count, connected: () => connections.size, cut,
  }
}

test('OneBot 冷启动、断线重连、代理热改和移动后按适配器当前分组选择网络', { timeout: 60000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-gateway-'))
  const fake = createFakeDsh({})
  const selfId = '20000002'
  const name = 'adapter-onebot'
  const gateway = await startMockOneBot({ selfId })
  const first = await tunnel(t, gateway)
  const second = await tunnel(t, gateway)
  t.after(async () => {
    await fake.dispose()
    await gateway.close()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  const proxy = (id, server) => ({
    id, enabled: true, detached: true, config: { mode: 'proxy', proxy: server.url },
  })
  writeSettings({
    enabled: true, setupDone: true,
    modules: { [name]: { enabled: true, instanceBotIds: [name] }, http: { enabled: true } },
    ext: {
      [name]: { selfId, wsUrl: gateway.wsUrl, wsToken: gateway.token, httpEnabled: false },
      http: { instances: [proxy('first', first), proxy('second', second)] },
    },
  }, {})
  const edit = change => canvasTree(change, canvasTree().revision)
  const { rootId } = canvasTree()
  const adapter = canvasTree().instances.find(row => row.moduleId === name).id
  const ids = {}
  for (const label of ['first', 'second']) {
    const tree = edit({ type: 'add', parentId: rootId, label })
    const groupId = ids[label] = tree.groups.find(row => row.label === label).id
    edit({ type: 'move', id: tree.instances.find(row => row.moduleId === 'http' && row.instance === label).id, groupId })
  }
  edit({ type: 'move', id: adapter, groupId: ids.first })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const wait = async condition => {
    for (let i = 0; i < 125; i++) {
      if (condition()) return
      await delay(60)
    }
    assert.fail(JSON.stringify({
      gateway: gateway.connected(), first: first.count(), second: second.count(), logs: fake.logs.slice(-8),
    }))
  }
  const online = () => gateway.connected() === 1 && gateway.sent('get_login_info').length > 0
  await wait(() => online() && first.connected() === 1)
  assert.equal(second.count(), 0)
  const starts = first.count()
  first.cut()
  await wait(() => online() && first.count() > starts && first.connected() === 1)
  const move = groupId => app.modules.changeGroup({ type: 'move', id: adapter, groupId }, canvasTree().revision)
  await move(ids.second)
  await wait(() => online() && !first.connected() && second.connected() === 1)
  const config = app.getConfig()
  const http = config.ext.http
  const instances = http.instances.map(item => item.id !== 'second' ? item :
    { ...item, config: { ...item.config, proxy: first.url } })
  app.setConfig({ ...config, ext: { ...config.ext, http: { ...http, instances } } })
  await wait(() => online() && first.connected() === 1 && !second.connected())
  const counts = [first.count(), second.count()]
  await move(rootId)
  await wait(() => online() && !first.connected() && !second.connected())
  await delay(2400)
  assert.equal(gateway.connected(), 1)
  assert.deepEqual([first.count(), second.count()], counts)
})

test('分组接入两份 OneBot，拒绝过期回调，备份换机和再次重启后仍各有一条连接', { timeout: 60000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-guide-'))
  let fake = createFakeDsh({})
  const name = 'adapter-onebot'
  const accounts = ['20000011', '20000012']
  const gateways = await Promise.all(accounts.map(selfId => startMockOneBot({ selfId })))
  t.after(async () => {
    await fake.dispose()
    await Promise.all(gateways.map(gateway => gateway.close()))
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  writeSettings({ enabled: true, modules: {} }, {})
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const post = async (path, body) =>
    (await fake.call(path, body, { 'content-type': 'application/json' })).json()
  const change = async edit => {
    const result = await post('/modules/tree/edit', { change: edit, revision: canvasTree().revision })
    assert.ok(result.ok, result.message)
    return result
  }
  const root = canvasTree().rootId
  const reserve = async () => {
    const { created } = await change({ type: 'instance', moduleId: name, groupId: root })
    const row = canvasTree().instances.find(item => item.id === created)
    return {
      requestId: 'd'.repeat(32), reserved: { id: created, groupId: root },
      instance: row.instance ? name + '@' + row.instance : name,
    }
  }
  const cancel = async pending => {
    const result = await post('/panel/connect/remove', pending)
    assert.ok(result.ok, result.message)
    assert.ok(!canvasTree().instances.some(row => row.id === pending.reserved.id))
  }
  const first = await reserve()
  const other = await reserve()
  await cancel(first)
  assert.ok(canvasTree().instances.some(row => row.id === other.reserved.id))
  await cancel(other)
  const replacement = await reserve()
  await cancel(first)
  assert.ok(canvasTree().instances.some(row => row.id === replacement.reserved.id))
  await cancel(replacement)
  const slots = []
  for (const label of ['工作', '游戏']) {
    const folder = await change({ type: 'add', label, parentId: root })
    const groupId = folder.groups.find(row => row.label === label).id
    const { created } = await change({ type: 'instance', moduleId: name, groupId })
    slots.push({ id: created, groupId })
  }
  const connect = (i, reserved = slots[i], overrides = {}) => post('/panel/connect', {
    adapterId: name, platform: 'qq', phase: 'connect', newAccount: true,
    requestId: String(i + 1).repeat(32), reserved,
    settings: { connectionMode: 'external', selfId: accounts[i], wsUrl: gateways[i].wsUrl,
      wsToken: gateways[i].token, httpEnabled: false, ...overrides },
  })
  await change({ type: 'update', id: slots[0].groupId, enabled: false })
  assert.equal((await connect(0)).ok, false)
  await change({ type: 'update', id: slots[0].groupId, enabled: true })
  const badWs = await connect(0, slots[0], { wsUrl: gateways[0].httpUrl + '?token=not-in-feedback' })
  assert.equal(badWs.ok, false)
  assert.match(badWs.message, /WebSocket/)
  assert.doesNotMatch(badWs.message, /not-in-feedback/)
  assert.equal(canvasTree().instances.find(row => row.id === slots[0].id).enabled, false)
  const badHttp = await connect(1, slots[1], { httpEnabled: true, httpUrl: gateways[1].wsUrl })
  assert.equal(badHttp.ok, false)
  assert.match(badHttp.message, /HTTP/)
  assert.equal(canvasTree().instances.find(row => row.id === slots[1].id).enabled, false)
  assert.equal((await connect(0, { ...slots[0], groupId: root })).ok, false)
  for (const index of [1, 0]) {
    const result = await connect(index)
    assert.ok(result.ok, result.message)
    const row = canvasTree().instances.find(r => r.id === slots[index].id)
    assert.equal(result.instance, row.instance ? name + '@' + row.instance : name)
    assert.equal((await connect(index)).instance, result.instance)
    assert.equal((await connect(index, slots[1 - index])).ok, false)
    for (let i = 0; i < 130 && !gateways[index].sent('get_login_info').length; i++) await delay(60)
    assert.equal(gateways[index].connected(), 1, fake.logs.slice(-8).join('\n'))
    if (index) assert.equal(gateways[0].connected(), 0)
  }
  const rows = canvasTree().instances.filter(row => row.moduleId === name)
  assert.equal(rows.length, 2)
  assert.ok(rows.every(row => row.enabled && slots.some(s => s.id === row.id && row.groupId === s.groupId)))
  assert.ok(gateways.every(g => g.connected() === 1))
  const zip = await createBackup({ version: '2.0.0-canvas.1' })
  const saved = canvasTree()
  const stop = async () => {
    await fake.dispose()
    for (let n = 0; n < 100 && gateways.some(g => g.connected()); n++) await delay(50)
    assert.ok(gateways.every(g => !g.connected()))
  }
  await stop()
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-restored-'))
  prepareStorage()
  await stageRestore(zip.file)
  assert.ok(pendingRestore())
  for (let reboot = 0; reboot < 2; reboot++) {
    fake = createFakeDsh({})
    const restored = (await import('../../packages/app/index.ts')).apply(fake.ctx)
    await restored.ready
    const debug = () => JSON.stringify(fake.logs.slice(-12))
    assert.ok(!pendingRestore(), debug())
    assert.deepEqual(canvasTree().groups, saved.groups)
    assert.deepEqual(canvasTree().instances.filter(row => row.moduleId === name), rows)
    for (let n = 0; n < 100 && gateways.some(g => !g.connected()); n++) await delay(50)
    assert.deepEqual(gateways.map(g => g.connected()), [1, 1], debug())
    await stop()
  }
})
