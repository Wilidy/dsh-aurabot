import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { proxyOptions } from '../../src/core/config/github-mirrors.ts'
import { proxyDispatcher } from '../../packages/modules/http/proxy.ts'
import { runPlugin } from '../../src/core/module/context/execution.ts'
import { installNetworkHook } from '../../src/core/module/context/network-hook.ts'
import { subscribe } from '../../packages/adapters/messaging.ts'

async function fixture(t, marker = 'proxy') {
  const sockets = new Set()
  const origin = createServer((req, res) => {
    res.write(req.socket.proxied || 'direct')
    if (req.url !== '/wait') res.end()
  })
  const proxy = createServer()
  const wss = new WebSocketServer({ server: origin })
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    wss.close()
    proxy.close()
    origin.close()
  })
  for (const server of [origin, proxy]) {
    server.on('connection', socket => sockets.add(socket))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  proxy.on('connect', (_req, socket) => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.proxied = marker
    origin.emit('connection', socket)
  })
  wss.on('connection', (socket, req) => {
    socket.send(req.socket.proxied || 'direct')
    socket.on('message', () => socket.send('pong'))
  })
  return { url: 'http://127.0.0.1:' + origin.address().port, proxy: 'http://127.0.0.1:' + proxy.address().port }
}

const receive = ws => new Promise((resolve, reject) => {
  ws.onmessage = event => resolve(event.data)
  ws.onerror = event => reject(event.error)
})

test('原生 fetch 与 WebSocket 走各自分组，停用只取消本实例的连接和未读完的响应体', { timeout: 10000 }, async t => {
  const original = { fetch, WebSocket }
  const { url, proxy } = await fixture(t)
  const dispatcher = proxyDispatcher(proxy)
  const provider = new AbortController()
  const network = rec => rec.key === 'proxy' ? { dispatcher, signal: provider.signal } : undefined
  const local = { key: 'local', lifetime: new AbortController(), network }
  const remote = { key: 'proxy', lifetime: new AbortController(), network }
  const release = installNetworkHook(network)
  t.after(() => { release(); return dispatcher.destroy() })
  const request = async rec => runPlugin(rec, async () => {
    await Promise.resolve()
    const ws = new WebSocket(url.replace('http:', 'ws:'), ['chat'])
    const via = receive(ws)
    const response = await fetch(url)
    assert.equal(await response.text(), rec === remote ? 'proxy' : 'direct')
    assert.equal(await via, rec === remote ? 'proxy' : 'direct')
    assert.equal(ws.protocol, 'chat')
    assert.ok(ws instanceof WebSocket && ws instanceof original.WebSocket)
    return ws
  })
  const [direct, proxied, host] = await Promise.all([request(local), request(remote), request(undefined)])
  const response = await runPlugin(remote, () => fetch(url + '/wait'))
  const reading = response.text()
  const closed = once(proxied, 'close')
  remote.lifetime.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  await closed
  for (const ws of [direct, host]) {
    const next = receive(ws)
    ws.send('ping')
    assert.equal(await next, 'pong')
  }
  const abort = new AbortController()
  const req = new Request(url + '/wait', { signal: abort.signal })
  const body = await runPlugin(local, () => fetch(req))
  abort.abort()
  await assert.rejects(body.text(), { name: 'AbortError' })
  const done = once(direct, 'close')
  release()
  await done
  assert.equal(host.readyState, WebSocket.OPEN)
  host.close()
  assert.equal(fetch, original.fetch)
  assert.equal(WebSocket, original.WebSocket)
})

test('带协议心跳的订阅连接仍使用所属分组的代理，停用时释放', { timeout: 8000 }, async t => {
  const { url, proxy } = await fixture(t)
  const dispatcher = proxyDispatcher(proxy)
  const network = () => ({ dispatcher })
  const record = { lifetime: new AbortController(), network }
  const off = installNetworkHook(network)
  t.after(() => { record.lifetime.abort(); off(); return dispatcher.destroy() })
  const route = Promise.withResolvers()
  const bot = { status: 'offline' }
  const send = await runPlugin(record, () => subscribe(record.lifetime.signal, bot,
    () => url.replace('http:', 'ws:'), (_, ready) => ready(),
    data => route.resolve(data), () => {}))
  assert.equal(await route.promise, 'proxy')
  record.lifetime.abort()
  assert.throws(() => send('ignored'), /未连接/)
})

test('缺少 dispatcher 支持时在尝试真实连接之前报错，两个内核分别卸载', t => {
  const Socket = globalThis.WebSocket
  const urls = []
  globalThis.WebSocket = class { constructor(url) { urls.push(url) } }
  const first = () => ({ dispatcher: {} })
  const second = () => undefined
  const off = installNetworkHook(first)
  const off2 = installNetworkHook(second)
  t.after(() => { off(); off2(); globalThis.WebSocket = Socket })
  const rec = { lifetime: new AbortController(), network: first }
  assert.throws(() => runPlugin(rec, () => new WebSocket('ws://example.invalid')), /阻止直连/)
  assert.deepEqual(urls, ['invalid url'])
  off()
  const prev = globalThis.fetch
  off()
  assert.equal(prev, globalThis.fetch)
  off2()
  assert.notEqual(prev, globalThis.fetch)
})

test('沙盒默认加载根 Hook 和 Clash，移动运行中的社区实例后原生网络和 ctx.http 共同切换', { timeout: 90000 }, async t => {
  const prior = process.env.AURABOT_DATA_DIR
  const previousFetch = globalThis.fetch
  const dir = tempV2Dir(join(tmpdir(), 'canvas-network-'))
  process.env.AURABOT_DATA_DIR = dir
  const fake = createFakeDsh({})
  const { url, proxy } = await fixture(t)
  t.after(async () => {
    await fake.dispose()
    if (prior === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prior
  })
  prepareStorage()
  const provider = join(dir, 'data', 'modules', 'root-probe')
  mkdirSync(provider, { recursive: true })
  writeFileSync(join(provider, 'package.json'), JSON.stringify({
    name: 'root-probe', type: 'module', main: 'index.mjs', aurabot: { api: 3, provides: ['root-probe'] },
  }))
  writeFileSync(join(provider, 'index.mjs'), `
    export function apply(ctx) {
      ctx.provide('root-probe', { async route(url) {
        await Promise.resolve()
        return (await fetch(url)).text()
      } })
    }
  `)
  const name = 'network-probe'
  const trace = join(dir, 'trace.log')
  const folder = join(dir, 'data', 'modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(trace, '')
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, type: 'module', main: 'index.mjs', aurabot: { api: 3, requires: ['http'] },
  }))
  writeFileSync(join(folder, 'index.mjs'), `
    import { appendFileSync } from 'node:fs'
    export const inject = ['root-probe']
    export async function apply(ctx) {
      const url = ${JSON.stringify(url)}
      const ws = new WebSocket(url.replace('http:', 'ws:'))
      const socket = await new Promise((resolve, reject) => {
        ws.onmessage = e => resolve(e.data)
        ws.onerror = e => reject(e.error)
      })
      const parent = await ctx.require('root-probe').route(url)
      if (parent !== 'direct') throw Error('父组服务误用子组代理')
      const raw = await (await fetch(url)).text()
      const client = await (await ctx.http.fetch(url)).text()
      appendFileSync(${JSON.stringify(trace)}, [socket, raw, client].join(',') + '\\n')
    }
  `)
  writeSettings({
    enabled: true, modules: { 'root-probe': { enabled: true }, [name]: { enabled: true }, http: { enabled: true } },
    ext: { http: { instances: [{ id: 'remote', enabled: true, detached: true, config: { mode: 'proxy', proxy } },
      { id: 'child', enabled: true, detached: true, config: { mode: 'inherit' } }] } },
  }, {})
  const { rootId } = canvasTree()
  const edit = change => canvasTree(change, canvasTree().revision)
  const branch = edit({ type: 'add', parentId: rootId, label: '网络' })
  const groupId = branch.groups.find(row => row.label === '网络').id
  const child = edit({ type: 'add', parentId: groupId, label: '业务' }).groups.find(row => row.label === '业务')
  const http = branch.instances.find(row => row.moduleId === 'http' && row.instance === 'remote')
  edit({ type: 'move', id: http.id, groupId })
  const inheriting = branch.instances.find(row => row.moduleId === 'http' && row.instance === 'child')
  edit({ type: 'move', id: inheriting.id, groupId: child.id })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const debug = () => JSON.stringify(fake.logs.slice(-15))
  for (const key of ['hook', 'http', 'http@remote', 'http@child', name]) assert.ok(app.modules.running(key), key + debug())
  assert.notEqual(globalThis.fetch, previousFetch)
  const move = groupId => app.modules.changeGroup({
    type: 'move', id: canvasTree().instances.find(row => row.moduleId === name).id, groupId,
  }, canvasTree().revision)
  const lines = () => readFileSync(trace, 'utf8').trim().split('\n')
  assert.deepEqual(lines(), ['direct,direct,direct'])
  await move(child.id)
  assert.deepEqual(lines(), ['direct,direct,direct', 'proxy,proxy,proxy'], debug())
  assert.equal(await (await fetch(url)).text(), 'direct')
  const toggle = enabled => app.modules.changeGroup({ type: 'update', id: groupId, enabled }, canvasTree().revision)
  await toggle(false)
  assert.ok(!app.modules.running(name))
  await toggle(true)
  assert.deepEqual(lines(), ['direct,direct,direct', 'proxy,proxy,proxy', 'proxy,proxy,proxy'], debug())
  await move(rootId)
  assert.deepEqual(lines(), ['direct,direct,direct', 'proxy,proxy,proxy', 'proxy,proxy,proxy', 'direct,direct,direct'], debug())
  assert.ok(!app.getConfig().ext.http.rules)
  await fake.dispose()
  assert.equal(globalThis.fetch, previousFetch)
})

test('两个分组并发连接同一目标时保持独立出口，切断代理后不改为直连', { timeout: 10000 }, async t => {
  const a = await fixture(t, 'a')
  const b = await fixture(t, 'b')
  const dispatchers = [proxyDispatcher(a.proxy), proxyDispatcher(b.proxy)]
  const network = rec => ({ dispatcher: dispatchers[rec.key] })
  const release = installNetworkHook(network)
  t.after(async () => {
    release()
    await Promise.all(dispatchers.map(dispatcher => dispatcher.destroy()))
  })
  const owners = [0, 1].map(key => ({ key, lifetime: new AbortController(), network }))
  const send = rec => runPlugin(rec, async () => {
    await Promise.resolve()
    const socket = new WebSocket(a.url.replace('http:', 'ws:'))
    const via = receive(socket)
    const body = await (await fetch(a.url)).text()
    const answer = [body, await via]
    socket.close()
    return answer
  })
  assert.deepEqual(await Promise.all([...owners, undefined].map(send)), [
    ['a', 'a'], ['b', 'b'], ['direct', 'direct'],
  ])
  await dispatchers[0].destroy()
  await assert.rejects(runPlugin(owners[0], () => fetch(a.url)))
  assert.deepEqual(await send(owners[1]), ['b', 'b'])
  assert.deepEqual(await send(undefined), ['direct', 'direct'])
})

test('新档案的根网络和沙盒各一份，移走 Clash 后重启不在根重新创建', { timeout: 60000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-root-network-'))
  let fake
  t.after(async () => {
    await fake?.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  writeSettings({ enabled: true, modules: {} }, {})
  const { apply } = await import('../../packages/app/index.ts')
  const boot = async () => {
    fake = createFakeDsh({})
    const app = apply(fake.ctx)
    await app.ready
    for (const key of ['hook', 'http', 'adapter-sandbox']) {
      assert.ok(app.modules.running(key), key + JSON.stringify(fake.logs.slice(-6)))
    }
    return app.modules
  }
  const placement = () => canvasTree().instances
    .filter(row => ['hook', 'http', 'adapter-sandbox'].includes(row.moduleId))
    .map(({ id, moduleId, groupId }) => ({ id, moduleId, groupId }))
    .sort((a, b) => a.moduleId.localeCompare(b.moduleId))
  const modules = await boot()
  const initial = placement()
  const { rootId } = canvasTree()
  assert.deepEqual(initial.map(row => row.moduleId), ['adapter-sandbox', 'hook', 'http'])
  assert.ok(initial.every(row => row.groupId === rootId))
  const http = modules.services.get('http')
  assert.equal(http.networkPolicy().dispatcher, undefined)
  const mirrors = proxyOptions(http.transport('market', 'market').mirrors)
  assert.ok(mirrors.proxyEnabled && mirrors.proxies.length)
  const change = command => modules.changeGroup(command, canvasTree().revision)
  await change({ type: 'add', parentId: rootId, label: '专用网络' })
  const groupId = canvasTree().groups.find(row => row.label === '专用网络').id
  await change({ type: 'move', id: initial[2].id, groupId })
  await fake.dispose()
  fake = undefined
  const restarted = await boot()
  assert.deepEqual(placement(), [initial[0], initial[1], { ...initial[2], groupId }])
  assert.equal(restarted.services.get('http'), null)
})
