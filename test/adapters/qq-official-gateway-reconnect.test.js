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
  emitClose() {
    for (const fn of this.handlers.close || []) fn({})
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

test('QQGateway: 运行期持续断网不受 maxRetries 限制，指数退避封顶 120s 并在网络恢复后重连', async (t) => {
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

  // Simulate prolonged offline period exceeding maxRetries (2) and reaching 120s cap
  failCreate = true
  sockets[0].emitClose() // retry 1: 1s
  const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 120_000, 120_000]
  for (const ms of expectedDelays) {
    t.mock.timers.tick(ms)
  }
  assert.equal(createCalls, 1 + expectedDelays.length)
  assert.ok(logs.some((m) => m.includes('120000ms 后第 8 次重连')))
  assert.ok(logs.some((m) => m.includes('120000ms 后第 9 次重连')))

  // Network returns on the next retry -> resumes cleanly
  failCreate = false
  t.mock.timers.tick(120_000)
  const recovered = sockets.at(-1)
  recovered.push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30_000 } })
  await flushMicrotasks()
  assert.equal(recovered.sent.at(-1).op, QQ_OP.RESUME)
  recovered.push({ op: QQ_OP.DISPATCH, s: 2, t: 'RESUMED', d: {} })
  assert.deepEqual(dispatches, ['READY', 'RESUMED'])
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

  t.mock.timers.tick(1_000)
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
  t.mock.timers.tick(1_000)
  sockets[1].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 10_000 } })
  await flushMicrotasks()
  assert.deepEqual(downs, ['心跳发送失败', '获取 token 失败'])

  failToken = false
  t.mock.timers.tick(2_000)
  assert.equal(sockets.length, 3)
})

function silentGateway(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sockets = []
  const gateway = new QQGateway({
    url: 'wss://gateway.test',
    token: async () => 'tok',
    intents: 1,
    readyTimeoutMs: 1500,
    onDispatch() {},
    socketFactory() {
      const socket = new MockSocket()
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => gateway.close())
  return { sockets, gateway }
}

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
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1500)
  assert.equal(sockets[1].closed, true)
  t.mock.timers.tick(2000)
  sockets[2].push({ op: QQ_OP.HELLO, d: { heartbeat_interval: 30000 } })
  await flushMicrotasks()
  assert.equal(sockets[2].sent[0].op, QQ_OP.RESUME)
  t.mock.timers.tick(1500)
  assert.equal(sockets[2].closed, true)
  gateway.close()
  t.mock.timers.tick(10000)
  assert.equal(sockets.length, 3)
})
