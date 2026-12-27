import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer } from 'node:net'
import { proxyAddress } from '../../packages/modules/http/proxy-address.ts'
import { createPluginScope } from '../../src/core/module/context/scope.ts'
import { apply } from '../../packages/modules/http/index.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'

test('分组代理切换对所有调用方生效，插件停用会释放代理', async (t) => {
  let tunnels = 0
  const echo = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    res.end(req.method + ':' + Buffer.concat(chunks))
  }).listen(0, '127.0.0.1')
  await once(echo, 'listening')
  const port = echo.address().port
  const proxy = createServer()
  proxy.on('connect', (_req, client, head) => {
    tunnels++
    const upstream = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(client).pipe(upstream)
    })
    client.on('close', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  let service, dispose
  t.after(() => {
    dispose?.()
    echo.closeAllConnections()
    echo.close()
    proxy.close()
  })
  const config = { mode: 'direct', proxy: '' }
  const provider = new AbortController()
  apply({
    scope: createPluginScope(provider.signal),
    config,
    on(event, fn) {
      if (event === 'dispose') dispose = fn
    },
    provide(_name, impl) {
      service = impl
    },
  })
  const plugin = (instanceId) =>
    createPluginContext(
      {
        id: 'demo',
        instanceId,
        log: {},
        onDispose: (fn) => {
          t.after(fn)
          return fn
        },
        settings: () => ({}),
        http: {},
      },
      {
        services: {
          names: () => ['http'],
          has: (id) => id === 'http',
          get: () => service,
          require: () => service,
        },
      },
    )
  const url = 'http://127.0.0.1:' + port
  const http = (await plugin('demo')).http
  assert.equal(typeof http, 'function')
  const decode = { responseType: 'text' }
  assert.equal(await http.get(url, decode), 'GET:')
  assert.equal(await http.request.get(url, decode), 'GET:')
  assert.equal((await http(url, decode)).status, 200)
  assert.ok((await http.head(url)) instanceof Headers)
  assert.equal(tunnels, 0)
  config.mode = 'proxy'
  config.proxy = 'http://127.0.0.1:' + proxy.address().port
  assert.equal(await (await plugin('demo@second')).http.post(url, 'hello', decode), 'POST:hello')
  assert.equal(tunnels, 1)
  assert.equal(await http.get(url, decode), 'GET:')
  const consumer = await plugin('demo')
  const oldClient = consumer.http
  provider.abort()
  dispose()
  service = null
  assert.equal(consumer.http, undefined)
  await assert.rejects(oldClient.get(url))
})

test('SOCKS 别名、清空分组代理后直连、请求不写入调用者规则', async (t) => {
  const end = createServer((_req, res) => res.end('ok')).listen(0, '127.0.0.1')
  await once(end, 'listening')
  let tunnels = 0
  const proxy = createTcpServer((socket) => {
    socket.once('data', (greeting) => {
      assert.equal(greeting[0], 5)
      socket.write(Buffer.from([5, 0]))
      socket.once('data', (request) => {
        assert.equal(request[1], 1)
        tunnels++
        const upstream = connect(end.address().port, '127.0.0.1', () => {
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
          upstream.pipe(socket).pipe(upstream)
        })
        socket.on('close', () => upstream.destroy())
        upstream.on('error', () => socket.destroy())
      })
    })
  }).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  let service,
    dispose,
    onConfig,
    writes = 0
  const config = { mode: 'direct', proxy: '' }
  apply({
    scope: createPluginScope(new AbortController().signal),
    config,
    on(event, fn) {
      if (event === 'dispose') dispose = fn
      else onConfig = fn
    },
    provide(_, value) {
      service = value
    },
    updateConfig(patch) {
      writes++
      Object.assign(config, patch)
      onConfig()
    },
  })
  t.after(() => {
    dispose()
    end.closeAllConnections()
    end.close()
    proxy.close()
  })
  const get = (instance) =>
    service
      .client('demo', instance, undefined, {}, '演示插件')
      .get('http://127.0.0.1:' + end.address().port)
      .then((r) => r.text())
  await Promise.all([get('a'), get('a'), get('b')])
  assert.equal(writes, 0)
  const direct = service.networkPolicy().signal
  config.githubProxy = false
  onConfig()
  assert.ok(!direct.aborted)
  config.mode = 'proxy'
  config.proxy = 'sock5://127.0.0.1:' + proxy.address().port
  onConfig()
  assert.ok(direct.aborted)
  const throughProxy = service.networkPolicy().signal
  assert.equal(await get('a'), 'ok')
  assert.equal(tunnels, 1)
  config.mode = 'direct'
  onConfig()
  assert.ok(throughProxy.aborted)
  await get('a')
  await get('b')
  assert.equal(writes, 0)
  assert.equal(tunnels, 1)
  config.mode = 'proxy'
  config.proxy = ''
  await assert.rejects(async () => get('b'), /阻止直连/)
  for (const [alias, protocol] of [
    ['sock', 'socks5h'],
    ['socks', 'socks5h'],
    ['sock4', 'socks4'],
    ['sock4a', 'socks4a'],
    ['sock5', 'socks5'],
    ['sock5h', 'socks5h'],
    ['https', 'https'],
  ]) {
    assert.equal(proxyAddress(alias + '：//localhost:7890').protocol, protocol + ':')
  }
})
