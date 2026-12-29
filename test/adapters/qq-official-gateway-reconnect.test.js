import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QQGateway, QQ_OP } from '../../packages/adapters/qq/qq-official/src/common/gateway.ts'

class MockSocket {
  constructor() {
    this.readyState = 1
    this.handlers = {}
    this.sent = []
    this.closed = false
    this.throwOnSend = false
  }
  addEventListener(type, fn) {
    ;(this.handlers[type] ||= []).push(fn)
  }
  send(raw) {
    if (this.throwOnSend) throw new Error('socket write failed')
    this.sent.push(JSON.parse(raw))
  }
  close() {
    this.closed = true
    this.readyState = 3
  }
  push(payload) {
    for (const fn of this.handlers.message || []) fn({ data: JSON.stringify(payload) })
  }
  emitClose(code) {
    for (const fn of this.handlers.close || []) fn({ code })
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

test('QQGateway: 首次握手超过 maxRetries 仍拒绝 connect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const gw = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => 'tok',
    intents: 1,
    maxRetries: 2,
    onDispatch: () => {},
    socketFactory: () => {
      const s = new MockSocket()
      sockets.push(s)
      return s
    },
  })
  t.after(() => gw.close())

  const p = gw.connect()
  sockets[0].emitClose()
  t.mock.timers.tick(1_000)
  sockets[1].emitClose()
  t.mock.timers.tick(2_000)
  sockets[2].emitClose()
  await assert.rejects(p, /重连 2 次仍失败/)
})

test('QQGateway: 运行期前五次每五秒重试，之后每分钟一次，恢复后重置', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const logs = []
  const dispatches = []
  let createCalls = 0
  let failCreate = false

  const gw = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => 'tok',
    intents: 1,
    maxRetries: 2,
    log: (m) => logs.push(m),
    onDispatch: (type) => dispatches.push(type),
    socketFactory: () => {
      createCalls += 1
      if (failCreate) throw new Error('ENOTFOUND')
      const s = new MockSocket()
      sockets.push(s)
      return s
    },
  })
  t.after(() => gw.close())

  const readyP = gw.connect()
  sockets[0].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30_000 } })
  await flushMicrotasks()
  sockets[0].push({ op: QQ_OP.DISPATCH, s: 1, t: 'READY', d: { session_id: 's1' } })
  await readyP

  failCreate = true
  sockets[0].emitClose()
  const expectedDelays = [...Array(5).fill(5000), 60000, 60000, 60000]
  for (const ms of expectedDelays) {
    const before = createCalls
    t.mock.timers.tick(ms - 1)
    assert.equal(createCalls, before)
    t.mock.timers.tick(1)
    assert.equal(createCalls, before + 1)
  }
  assert.equal(createCalls, 1 + expectedDelays.length)
  assert.ok(logs.some((m) => m.includes('5000ms 后第 5 次重连')))
  assert.ok(logs.some((m) => m.includes('60000ms 后第 6 次重连')))

  // Network returns on the next retry -> resumes cleanly
  failCreate = false
  t.mock.timers.tick(60_000)
  const recovered = sockets.at(-1)
  recovered.push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30_000 } })
  await flushMicrotasks()
  assert.equal(recovered.sent.at(-1).op, QQ_OP.RESUME)
  recovered.push({ op: QQ_OP.DISPATCH, s: 2, t: 'RESUMED', d: {} })
  assert.deepEqual(dispatches, ['READY', 'RESUMED'])
  recovered.emitClose()
  t.mock.timers.tick(5000)
  assert.equal(sockets.length, 3)
})

test('QQGateway: 连续 2 次心跳无 ACK 触发心跳超时重连，收到 ACK 正常清零', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const downs = []
  let hbTick = null

  const gw = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => 'tok',
    intents: 1,
    timers: {
      setInterval(fn) {
        hbTick = fn
        return () => {
          if (hbTick === fn) hbTick = null
        }
      },
    },
    onDown: (reason) => downs.push(reason),
    onDispatch: () => {},
    socketFactory: () => {
      const s = new MockSocket()
      sockets.push(s)
      return s
    },
  })
  t.after(() => gw.close())

  const readyP = gw.connect()
  sockets[0].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 10_000 } })
  await flushMicrotasks()
  sockets[0].push({ op: QQ_OP.DISPATCH, s: 1, t: 'READY', d: { session_id: 's1' } })
  await readyP

  // Healthy heartbeat with ACK resets missedAcks
  hbTick()
  sockets[0].push({ op: QQ_OP.HEARTBEAT_ACK })
  hbTick()
  sockets[0].push({ op: QQ_OP.HEARTBEAT_ACK })
  assert.deepEqual(downs, [])

  // Server-pushed op=1 heartbeat should not prematurely trip missedAcks
  sockets[0].push({ op: QQ_OP.HEARTBEAT })
  sockets[0].push({ op: QQ_OP.HEARTBEAT })
  assert.deepEqual(downs, [])

  // Two unacknowledged scheduled ticks -> third tick detects timeout & reconnects
  hbTick()
  hbTick()
  assert.deepEqual(downs, [])
  hbTick()
  assert.deepEqual(downs, ['心跳超时'])
  assert.equal(sockets[0].closed, true)

  t.mock.timers.tick(5_000)
  assert.equal(sockets.length, 2)
})

test('QQGateway: 运行期获取 token 失败或发送心跳抛错自动调度重连', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const downs = []
  let hbTick = null
  let failToken = false

  const gw = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => {
      if (failToken) throw new Error('token endpoint unreachable')
      return 'tok'
    },
    intents: 1,
    timers: {
      setInterval(fn) {
        hbTick = fn
        return () => {
          if (hbTick === fn) hbTick = null
        }
      },
    },
    onDown: (reason) => downs.push(reason),
    onDispatch: () => {},
    socketFactory: () => {
      const s = new MockSocket()
      sockets.push(s)
      return s
    },
  })
  t.after(() => gw.close())

  const readyP = gw.connect()
  sockets[0].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 10_000 } })
  await flushMicrotasks()
  sockets[0].push({ op: QQ_OP.DISPATCH, s: 1, t: 'READY', d: { session_id: 's1' } })
  await readyP

  // Heartbeat send throws -> triggers reconnect
  sockets[0].throwOnSend = true
  hbTick()
  assert.deepEqual(downs, ['心跳发送失败'])

  // Next reconnect fails token fetch -> schedules another reconnect instead of stalling
  failToken = true
  t.mock.timers.tick(5_000)
  sockets[1].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 10_000 } })
  await flushMicrotasks()
  assert.deepEqual(downs, ['心跳发送失败', '获取 token 失败'])

  failToken = false
  t.mock.timers.tick(5_000)
  assert.equal(sockets.length, 3)
})

function silentGateway(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const gateway = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => 'tok',
    intents: 1,
    readyTimeoutMs: 1500,
    onDispatch() {},
    ...options,
    socketFactory() {
      const socket = new MockSocket()
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => gateway.close())
  return { sockets, gateway }
}

async function onlineGateway(t, options) {
  const { sockets, gateway } = silentGateway(t, options)
  const ready = gateway.connect()
  sockets[0].push({ op: QQ_OP.DISPATCH, s: 23, t: 'READY', d: { session_id: 'one' } })
  await ready
  return sockets
}

async function hello(socket) {
  socket.push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30000 } })
  await flushMicrotasks()
  return socket.sent[0]
}

test('两次 RESUME 只断开或超时，自动退回完整登录，随后使用新会话', async t => {
  const sockets = await onlineGateway(t)
  sockets[0].push({ op: QQ_OP.RECONNECT })
  t.mock.timers.tick(5000)
  assert.equal((await hello(sockets[1])).op, QQ_OP.RESUME)
  sockets[1].emitClose(1006)
  t.mock.timers.tick(5000)
  assert.equal((await hello(sockets[2])).op, QQ_OP.RESUME)
  t.mock.timers.tick(1500)
  t.mock.timers.tick(5000)
  assert.equal((await hello(sockets[3])).op, QQ_OP.IDENTIFY)
  sockets[3].push({ op: QQ_OP.DISPATCH, s: 42, t: 'READY', d: { session_id: 'two' } })
  sockets[3].emitClose(1000)
  t.mock.timers.tick(5000)
  const { d } = await hello(sockets[4])
  assert.equal(d.session_id, 'two')
  assert.equal(d.seq, 42)
})

test('只有 error 也会恢复，迟到的旧连接事件不影响新连接', async t => {
  const sockets = await onlineGateway(t)
  const error = sockets[0].handlers.error[0]
  error({})
  error({})
  t.mock.timers.tick(250)
  assert.ok(sockets[0].closed)
  t.mock.timers.tick(5000)
  error({})
  sockets[0].emitClose(4915)
  assert.equal((await hello(sockets[1])).op, QQ_OP.RESUME)
  sockets[1].push({ op: 0, t: 'RESUMED' })
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[1].closed, false)
})

test('error 后收到限流关闭码时等待一分钟，保留会话且只重连一次', async t => {
  const sockets = await onlineGateway(t)
  sockets[0].handlers.error[0]({})
  sockets[0].emitClose(4008)
  t.mock.timers.tick(59999)
  assert.equal(sockets.length, 1)
  t.mock.timers.tick(1)
  assert.equal((await hello(sockets[1])).op, QQ_OP.RESUME)
})

for (const code of [4914, 4915]) {
  test(`QQ 平台限制 ${code} 报告原因并停止重连`, async t => {
    const reports = []
    const sockets = await onlineGateway(t, { onDown: (...args) => reports.push(args) })
    sockets[0].emitClose(code)
    t.mock.timers.tick(120000)
    assert.equal(sockets.length, 1)
    assert.equal(reports.length, 1)
    assert.ok(reports[0][0].includes(String(code)))
    assert.equal(reports[0][1], undefined)
  })
}

test('INVALID_SESSION 依据可恢复标记决定恢复还是重新登录', async t => {
  const sockets = await onlineGateway(t)
  sockets[0].push({ op: QQ_OP.INVALID_SESSION, d: true })
  t.mock.timers.tick(5000)
  assert.equal((await hello(sockets[1])).op, QQ_OP.RESUME)
  sockets[1].push({ op: QQ_OP.INVALID_SESSION, d: false })
  t.mock.timers.tick(5000)
  assert.equal((await hello(sockets[2])).op, QQ_OP.IDENTIFY)
})

test('首次握手超时后清理待重连计时器，拒绝迟到的 READY', async (t) => {
  const { sockets, gateway } = silentGateway(t)
  const ready = gateway.connect()
  sockets[0].emitClose()
  t.mock.timers.tick(1000)
  sockets[1].emitClose()
  t.mock.timers.tick(500)
  await assert.rejects(ready, /READY/)
  t.mock.timers.tick(5000)
  assert.equal(sockets.length, 2)
})

test('运行期重连没有收到 HELLO 或 RESUMED 时继续退避，关闭后停止重连', async (t) => {
  const { sockets, gateway } = silentGateway(t)
  const ready = gateway.connect()
  sockets[0].push({ op: QQ_OP.DISPATCH, s: 1, t: 'READY', d: { session_id: 'one' } })
  await ready
  sockets[0].emitClose()
  t.mock.timers.tick(5000)
  t.mock.timers.tick(1500)
  assert.equal(sockets[1].closed, true)
  t.mock.timers.tick(5000)
  sockets[2].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30000 } })
  await flushMicrotasks()
  assert.equal(sockets[2].sent[0].op, QQ_OP.RESUME)
  t.mock.timers.tick(1500)
  assert.equal(sockets[2].closed, true)
  gateway.close()
  t.mock.timers.tick(10000)
  assert.equal(sockets.length, 3)
})
