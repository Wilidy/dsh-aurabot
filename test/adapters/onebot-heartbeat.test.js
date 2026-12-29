import test from 'node:test'
import assert from 'node:assert/strict'
import { createOneBotConnection } from '../../packages/adapters/qq/onebot-v11/src/connection.ts'
import { heartbeatMs } from '../../packages/adapters/heartbeat.ts'

const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(t, heartbeatSeconds) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const original = globalThis.WebSocket
  const sockets = []
  const warnings = []
  const events = []
  globalThis.WebSocket = class {
    readyState = 0
    calls = []
    constructor() { sockets.push(this) }
    send(body) {
      const call = JSON.parse(body)
      this.calls.push(call)
      if (call.action === 'get_supported_actions') this.reply({ actions: [] })
    }
    close() { this.readyState = 3 }
    reply(data, retcode = 0) {
      const echo = this.calls.at(-1).echo
      this.onmessage({ data: JSON.stringify({ echo, data, retcode }) })
    }
    async login() {
      this.readyState = 1
      this.onopen()
      assert.equal(this.calls.at(-1).action, 'get_login_info')
      this.reply({ user_id: 1234 })
      await flush()
    }
  }
  const connection = createOneBotConnection({
    heartbeatSeconds,
    endpoint: () => ({ wsUrl: 'ws://localhost' }),
    enabled: () => true, expectedAccount: () => '1234',
    log: { info() {}, debug() {}, warn: line => warnings.push(line) },
    onOnline() {}, onState() {}, onOffline() {}, onEvent: event => events.push(event),
  })
  t.after(() => {
    connection.client.stop()
    globalThis.WebSocket = original
  })
  connection.client.start()
  return { connection, sockets, warnings, events }
}

test('OneBot 即使状态正常也定期复核账号，换号立即离线且重连不会绑定新账号', async t => {
  const { connection, sockets } = setup(t, 30)
  const socket = sockets[0]
  await socket.login()
  for (const user_id of [1234, 5678]) {
    t.mock.timers.tick(30000)
    assert.equal(socket.calls.at(-1).action, 'get_status')
    socket.reply({ good: true, online: true })
    await flush()
    assert.equal(socket.calls.at(-1).action, 'get_login_info')
    socket.reply({ user_id })
    await flush()
    assert.equal(connection.verified, user_id === 1234)
  }
  t.mock.timers.tick(5000)
  sockets[1].readyState = 1
  sockets[1].onopen()
  sockets[1].reply({ user_id: 5678 })
  await flush()
  assert.equal(connection.verified, false)
  assert.equal(connection.wrongAccount, '5678')
})

test('OneBot 不转发其他账号消息，离线通知立即停止当前连接', async t => {
  const { connection, sockets, events } = setup(t)
  for (const event of [
    { post_type: 'message', self_id: 5678 },
    { post_type: 'notice', notice_type: 'bot_offline', self_id: 1234 },
    { post_type: 'meta_event', meta_event_type: 'heartbeat', status: { online: false } },
  ]) {
    const socket = sockets.at(-1)
    await socket.login()
    socket.onmessage({ data: JSON.stringify(event) })
    await flush()
    assert.equal(connection.verified, false)
    assert.deepEqual(events.splice(0), event.notice_type === 'bot_offline' ? [event] : [])
    t.mock.timers.tick(5000)
  }
})

test('OneBot 默认五秒探测，健康回执清零，连续两次异常断开并重新核对账号', async t => {
  const { connection, sockets } = setup(t)
  const socket = sockets[0]
  await socket.login()
  for (const status of [{ good: false }, { good: true }, { online: false }, { good: false }]) {
    assert.equal(connection.verified, true)
    const count = socket.calls.length
    t.mock.timers.tick(4999)
    assert.equal(socket.calls.length, count)
    t.mock.timers.tick(1)
    assert.equal(socket.calls.at(-1).action, 'get_status')
    socket.reply(status)
    await flush()
  }
  assert.equal(connection.verified, false)
  assert.equal(socket.readyState, 3)
  t.mock.timers.tick(5000)
  await sockets[1].login()
  assert.equal(connection.verified, true)
  socket.reply({ good: false })
  connection.client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[1].calls.some(call => call.action === 'get_status'), false)
})

test('OneBot 心跳超时不并发，手动停用后不再重连', async t => {
  const { connection, sockets } = setup(t, 1)
  const socket = sockets[0]
  await socket.login()
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(connection.verified, true)
  t.mock.timers.tick(1)
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(socket.calls.filter(c => c.action === 'get_status').length, 2)
  assert.equal(connection.verified, false)
  connection.client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 1)
})

test('OneBot 旧网关不支持状态接口时改用登录账号，支持 1 至 30 秒', async t => {
  assert.deepEqual([0, 1, 30, 31, 1.5].map(heartbeatMs), [5000, 1000, 30000, 5000, 5000])
  const { connection, sockets } = setup(t, 30)
  const socket = sockets[0]
  await socket.login()
  t.mock.timers.tick(30000)
  socket.reply(null, 1404)
  await flush()
  assert.equal(socket.calls.at(-1).action, 'get_login_info')
  socket.reply({ user_id: '1234' })
  await flush()
  t.mock.timers.tick(30000)
  assert.equal(socket.calls.at(-1).action, 'get_login_info')
  assert.equal(connection.verified, true)
})

test('OneBot 连接失败前五次等五秒，之后每分钟一次，健康后重置', async t => {
  const { sockets } = setup(t)
  for (const delay of [...Array(5).fill(5000), 60000, 60000]) {
    const count = sockets.length
    sockets.at(-1).onerror()
    t.mock.timers.tick(delay - 1)
    assert.equal(sockets.length, count)
    t.mock.timers.tick(1)
    assert.equal(sockets.length, count + 1)
  }
  const socket = sockets.at(-1)
  await socket.login()
  t.mock.timers.tick(5000)
  socket.reply({ good: true })
  await flush()
  socket.onerror()
  t.mock.timers.tick(5000)
  assert.notEqual(sockets.at(-1), socket)
})

test('OneBot 事件连接卡在关闭状态且没有 close 通知时主动重连', async t => {
  const { connection, sockets } = setup(t)
  await sockets[0].login()
  sockets[0].readyState = 2
  t.mock.timers.tick(5000)
  assert.equal(connection.verified, false)
  t.mock.timers.tick(5000)
  assert.equal(sockets.length, 2)
  await sockets[1].login()
  assert.equal(connection.verified, true)
})

test('OneBot 已声明推送心跳后，即使状态请求正常也能发现推送中断', async t => {
  const { connection, sockets, warnings } = setup(t)
  const socket = sockets[0]
  await socket.login()
  socket.onmessage({ data: JSON.stringify({
    post_type: 'meta_event', meta_event_type: 'heartbeat', interval: 5000,
  }) })
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(5000)
    socket.reply({ online: true, good: true })
    await flush()
  }
  assert.equal(connection.verified, false)
  assert.ok(warnings.some(line => line.includes('停止推送心跳')))
})

test('OneBot 发送回执连续超时只告警，不自动重发', async t => {
  const { connection, sockets, warnings } = setup(t)
  const socket = sockets[0]
  await socket.login()
  for (let i = 0; i < 2; i++) {
    const send = connection.bot.internal('send_private_msg', {}, { timeoutMs: 100 })
    t.mock.timers.tick(100)
    await assert.rejects(send, /超时/)
  }
  assert.equal(socket.calls.filter(c => c.action === 'send_private_msg').length, 2)
  assert.ok(warnings.some(line => line.includes('连续两次发送消息超时')))
})
