import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SatoriClient, satoriEndpoints } from '../../packages/adapters/satori/src/client.ts'
import { inboundOf } from '../../packages/adapters/satori/src/index.ts'

const silentLog = { debug() {}, info() {}, warn() {}, error() {} }

class FakeSocket {
  static OPEN = 1
  static instances = []

  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.closed = null
    FakeSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN
      this.onopen?.({})
    })
  }

  send(raw) {
    this.sent.push(JSON.parse(raw))
  }

  close(code, reason) {
    this.readyState = 3
    this.closed = { code, reason }
    this.onclose?.({ code, reason })
  }

  receive(packet) {
    this.onmessage?.({ data: JSON.stringify(packet) })
  }
}

test('地址归一：http / ws / 末尾带 v1 都拆得出 HTTP 根和事件地址', () => {
  assert.deepEqual(satoriEndpoints('http://127.0.0.1:5140'), {
    http: 'http://127.0.0.1:5140',
    ws: 'ws://127.0.0.1:5140/v1/events',
  })
  assert.deepEqual(satoriEndpoints('wss://bot.example.com/satori/v1'), {
    http: 'https://bot.example.com/satori',
    ws: 'wss://bot.example.com/satori/v1/events',
  })
})

test('连上先发 IDENTIFY，收 READY 才算连上', async () => {
  FakeSocket.instances.length = 0
  const events = []
  const client = new SatoriClient({
    endpoint: 'http://127.0.0.1:5140',
    token: 'secret',
    log: silentLog,
    webSocketImpl: FakeSocket,
    onEvent: (event) => events.push(event),
  })

  const connecting = client.connect()
  await new Promise((resolve) => setImmediate(resolve))
  const socket = FakeSocket.instances[0]
  assert.deepEqual(socket.sent[0], { op: 3, body: { token: 'secret' } })

  socket.receive({ op: 4, body: { logins: [{ user: { id: '42' }, platform: 'discord' }] } })
  const logins = await connecting
  assert.equal(logins[0].user.id, '42')
  assert.equal(client.connected, true)

  socket.receive({ op: 0, body: { sn: 9, type: 'message-created' } })
  assert.equal(events.length, 1)
  client.close()
})

test('掉线后自动重连，并带上一次收到的 sn 做会话恢复', async () => {
  FakeSocket.instances.length = 0
  const client = new SatoriClient({
    endpoint: 'http://127.0.0.1:5140',
    log: silentLog,
    webSocketImpl: FakeSocket,
    maxBackoffMs: 1,
  })

  const connecting = client.connect()
  await new Promise((resolve) => setImmediate(resolve))
  const first = FakeSocket.instances[0]
  first.receive({ op: 4, body: { logins: [{ user: { id: '42' } }] } })
  await connecting
  first.receive({ op: 0, body: { sn: 77, type: 'message-created' } })

  first.close(1006, 'network')

  await new Promise((resolve) => setTimeout(resolve, 1200))

  const second = FakeSocket.instances[1]
  assert.ok(second, '应该自动建了第二条连接')
  assert.deepEqual(second.sent[0], { op: 3, body: { sn: 77 } })
  client.close()
})

test('Satori 心跳丢失后自动重连，重连握手卡住也能继续尝试', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  FakeSocket.instances.length = 0
  let beat
  const client = new SatoriClient({
    endpoint: 'http://localhost:5140', webSocketImpl: FakeSocket, log: silentLog,
    heartbeatMs: 1000,
    timers: { setInterval(fn, ms) {
      assert.equal(ms, 1000)
      beat = fn
      return () => { beat = null }
    } },
  })
  t.after(() => client.close())
  const ready = client.connect()
  await Promise.resolve()
  const first = FakeSocket.instances[0]
  first.receive({ op: 4, body: { logins: [{ user: { id: '42' } }] } })
  await ready
  // 启动阶段事件循环被阻塞，首次心跳延迟不能误判为离线。
  t.mock.timers.tick(16000)
  beat()
  assert.equal(client.connected, true)
  assert.equal(first.sent.at(-1).op, 1)
  first.receive({ op: 2 })
  t.mock.timers.tick(2000)
  beat()
  assert.equal(client.connected, true)
  t.mock.timers.tick(1000)
  beat()
  assert.equal(client.connected, false)
  assert.equal(beat, null)
  t.mock.timers.tick(5000)
  assert.equal(FakeSocket.instances.length, 2)
  await Promise.resolve()
  t.mock.timers.tick(15000)
  assert.ok(FakeSocket.instances[1].closed)
  t.mock.timers.tick(5000)
  assert.equal(FakeSocket.instances.length, 3)
  client.close()
  await Promise.resolve()
  t.mock.timers.tick(60000)
  assert.equal(FakeSocket.instances.length, 3)
})

test('Satori 无 close 的半关闭连接会自动恢复，等待中不会重复建连', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  FakeSocket.instances.length = 0
  let heartbeat
  const states = []
  const client = new SatoriClient({
    endpoint: 'http://localhost:5140', webSocketImpl: FakeSocket, log: silentLog,
    timers: { setInterval(fn) { heartbeat = fn; return () => { heartbeat = null } } },
    onDown: reason => states.push(reason),
  })
  t.after(() => client.close())
  const ready = client.connect()
  await Promise.resolve()
  const first = FakeSocket.instances[0]
  const login = { op: 4, body: { logins: [{ user: { id: '42' } }] } }
  first.receive(login)
  await ready
  first.readyState = 2
  heartbeat()
  assert.match(states[0], /5 秒后自动重连/)
  await assert.rejects(client.connect(), /已经在连接中/)
  t.mock.timers.tick(5000)
  await Promise.resolve()
  FakeSocket.instances[1].receive(login)
  first.close(1006, 'late close')
  assert.equal(client.connected, true)
  assert.equal(states.length, 1)
})

test('事件翻成 InboundMessage：私聊、群聊、元素树都对', () => {
  const direct = []
  const bot = { rememberDirect: (userId, channelId) => direct.push([userId, channelId]) }

  const privateMessage = inboundOf(
    {
      type: 'message-created',
      timestamp: 1_700_000_000_000,
      message: { id: 'm1', content: '<text>你好</text><img src="https://example.com/a.png"/>' },
      channel: { id: 'direct-1', type: 1 },
      user: { id: '7', name: '小明' },
    },
    bot,
  )
  assert.equal(privateMessage.type, 'private')
  assert.equal(privateMessage.channelId, 'direct-1')
  assert.equal(privateMessage.content, '你好')
  assert.equal(privateMessage.elements.length, 2)
  assert.deepEqual(direct, [['7', 'direct-1']])

  const groupMessage = inboundOf(
    {
      type: 'message-created',
      message: { id: 'm2', content: '<text>在吗</text>' },
      channel: { id: 'channel-9', type: 0 },
      guild: { id: 'guild-1' },
      user: { id: '8', nick: '小红' },
      member: { nick: '本群小红' },
    },
    bot,
  )
  assert.equal(groupMessage.type, 'group')
  assert.equal(groupMessage.guildId, 'guild-1')
  assert.equal(groupMessage.userName, '小红')
  assert.equal(groupMessage.memberName, '本群小红')

  assert.equal(inboundOf({ type: 'guild-added' }, bot), null)
})
