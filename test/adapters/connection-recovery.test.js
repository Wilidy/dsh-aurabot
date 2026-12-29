import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import undici from 'undici'
import { subscribe, SubscriptionRejected } from '../../packages/adapters/messaging.ts'
import { apply as telegram } from '../../packages/adapters/telegram/src/plugin.ts'
import { apply as bilibili } from '../../packages/adapters/bilibili/src/plugin.ts'

test('订阅端真实 WebSocket 丢失 PONG 后自动重连，正常 PONG 可维持空闲连接', { timeout: 12000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false })
  const lifetime = new AbortController()
  t.after(() => {
    lifetime.abort()
    for (const ws of server.clients) ws.terminate()
    server.close()
  })
  await once(server, 'listening')
  const received = Promise.withResolvers()
  const statuses = []
  const bot = { status: 'offline' }
  let count = 0
  server.on('connection', ws => {
    const id = ++count
    let pings = 0
    ws.on('ping', data => {
      if (id === 1) return
      ws.pong(data)
      if (++pings === 5) ws.send('restored')
    })
  })
  await subscribe(lifetime.signal, bot, () => 'ws://127.0.0.1:' + server.address().port,
    (_, ready) => ready(), data => received.resolve(data), reason => statuses.push(reason),
    { heartbeatInterval: 100 })
  assert.equal(await received.promise, 'restored')
  assert.equal(count, 2)
  assert.deepEqual(statuses, [undefined, 'WebSocket 心跳超时，5 秒后自动重连', undefined])
})

test('订阅连接不依赖 close 事件，握手与构造失败继续退避，迟到事件和停用不再建连', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const previous = undici.WebSocket
  const controller = new AbortController()
  t.after(() => { controller.abort(); undici.WebSocket = previous })
  let builds = 0
  undici.WebSocket = class {
    readyState = 1
    constructor() {
      if (++builds === 3) throw Error('unreachable')
      sockets.push(this)
    }
    close() { this.readyState = 3 }
  }
  const bot = { status: 'offline' }
  const states = []
  const connecting = subscribe(controller.signal, bot, () => 'ws://example.invalid',
    (_, ready) => ready(), () => assert.fail('旧连接不应投递消息'), reason => states.push(reason),
    { handshakeTimeout: 250 })
  sockets[0].onopen()
  const send = await connecting
  sockets[0].onerror()
  sockets[0].onclose()
  assert.throws(() => send('test'), /未连接/)
  t.mock.timers.tick(5000)
  assert.equal(sockets.length, 2)
  t.mock.timers.tick(250)
  assert.equal(sockets[1].readyState, 3)
  for (let i = 3; i <= 6; i++) {
    t.mock.timers.tick(5000)
    assert.equal(builds, i)
    if (i !== 3) sockets.at(-1).onerror()
  }
  assert.match(states.at(-1), /60 秒/)
  t.mock.timers.tick(59999)
  assert.equal(builds, 6)
  t.mock.timers.tick(1)
  sockets.at(-1).onopen()
  sockets[0].onmessage({ data: 'old' })
  sockets[0].onerror()
  assert.equal(bot.status, 'online')
  sockets.at(-1).onclose()
  controller.abort()
  t.mock.timers.tick(120000)
  assert.equal(builds, 7)
})

test('登录被明确拒绝时结束订阅，握手期间停用也能及时结束', async t => {
  const previous = undici.WebSocket
  let socket
  undici.WebSocket = class {
    constructor() { socket = this }
    close() {}
  }
  t.after(() => { undici.WebSocket = previous })
  const controller = new AbortController()
  const connect = () => subscribe(controller.signal, {}, () => 'ws://example.invalid',
    () => {}, () => { throw new SubscriptionRejected('密码错误') }, () => {})
  const rejected = connect()
  socket.onopen()
  socket.onmessage({ data: 'denied' })
  await assert.rejects(rejected, /密码错误/)
  const pending = connect()
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

function polling(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const lifetime = new AbortController()
  const states = []
  const ctx = {
    instanceId: 'test',
    dataDir: () => ':memory:',
    on() {},
    async adapter(spec) {
      ctx.bot = await spec.connect({}, {
        signal: lifetime.signal,
        statusChanged: reason => states.push(reason),
        emitEvent: () => { ctx.delivered = ctx.bot.status },
      })
      return { bot: ctx.bot }
    },
  }
  t.after(() => lifetime.abort())
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  return { ctx, states, tick, lifetime }
}

test('Telegram 初始轮询连续失败转为低频探测，限流等待后恢复，保留 offset，鉴权失败停止', async t => {
  const { ctx, states, tick } = polling(t)
  const offsets = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/getMe')) return Response.json({ ok: true, result: { id: 42, username: 'test' } })
    offsets.push(JSON.parse(options.body).offset)
    if (offsets.length <= 2) throw new TypeError('offline')
    if (offsets.length === 3)
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 80 } })
    if (offsets.length === 4)
      return Response.json({ ok: true, result: [{ update_id: 40, poll: { id: 'x' } }] })
    if (offsets.length === 5) throw new TypeError('offline again')
    return Response.json({ ok: false, error_code: 401, description: 'denied' })
  })
  await telegram(ctx, { token: '42:test', endpoint: 'https://example.invalid', slash: false, retryTimes: 1 })
  await tick(0)
  assert.match(states.at(-1), /5 秒/)
  await tick(5000)
  assert.match(states.at(-1), /60 秒/)
  await tick(60000)
  assert.match(states.at(-1), /80 秒/)
  await tick(79999)
  assert.equal(offsets.length, 3)
  await tick(1)
  assert.equal(ctx.delivered, 'online')
  assert.equal(offsets.at(-1), 41)
  assert.match(states.at(-1), /5 秒/)
  await tick(5000)
  assert.equal(ctx.bot.status, 'error')
  await tick(120000)
  assert.equal(offsets.length, 6)
})

test('哔哩哔哩私信达到停轮询阈值后仍能恢复，恢复后按原间隔轮询，停用取消等待', async t => {
  const { ctx, states, tick, lifetime } = polling(t)
  const cursors = []
  ctx.require = () => ({
    connect: async (_, signal) => ({
      uid: '42', signal, native: () => () => {},
      comments: { notifications: async () => ({ items: [] }) },
      messages: {
        async newSessions(since) {
          cursors.push(since)
          if (cursors.length === 1) return { session_list: [{ session_ts: 12, session_type: 2 }] }
          if (cursors.length <= 3) throw Error('offline')
          return { session_list: [] }
        },
      },
    }),
  })
  await bilibili(ctx, { selfId: '42', pollInterval: 3000, pollAutoShutdownThreshold: 2, pollFailureThreshold: 10 })
  await tick(0)
  await tick(3000)
  assert.match(states.at(-1), /5 秒/)
  await tick(5000)
  assert.match(states.at(-1), /60 秒/)
  await tick(59999)
  assert.equal(ctx.bot.status, 'offline')
  await tick(1)
  assert.equal(ctx.bot.status, 'online')
  await tick(3000)
  assert.deepEqual(cursors, [0, 12, 12, 12, 12])
  lifetime.abort()
  await tick(120000)
  assert.equal(cursors.length, 5)
})
