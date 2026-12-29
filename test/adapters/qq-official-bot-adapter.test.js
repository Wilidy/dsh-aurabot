import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createHub } from '../helpers/hub.js'
import { chatToolsFor } from '../helpers/chat-tools.js'
import { normalize } from '../../src/core/config/index.ts'
import { createQQOfficialBotSpec } from '../../packages/adapters/qq/qq-official/src/index.ts'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

class FakeGatewaySocket {
  constructor() {
    this.handlers = {}
    this.sent = []
    this.closed = false
    queueMicrotask(() => this.push({ op: 10, d: { heartbeat_interval: 30000 } }))
  }

  addEventListener(type, handler) {
    ;(this.handlers[type] ||= []).push(handler)
  }

  send(raw) {
    const payload = JSON.parse(raw)
    this.sent.push(payload)
    if (payload.op === 2) {
      queueMicrotask(() =>
        this.push({
          op: 0,
          s: 1,
          t: 'READY',
          d: { session_id: 'sess-2', user: { id: 'bot-openid' } },
        }),
      )
    }
  }

  close() {
    this.closed = true
  }

  push(payload) {
    this.emit('message', { data: JSON.stringify(payload) })
  }

  emit(type, event) {
    for (const handler of this.handlers[type] || []) handler(event)
  }
}

function createHarness(uploadResult = { file_info: 'image-ticket' }, options = {}) {
  const requests = []
  const messages = []
  let socket = null

  const fetchImpl = async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    assert.equal(
      new URL(String(url)).hostname,
      path === '/app/getAppAccessToken' ? 'bots.qq.com' : 'api.sgroup.qq.com',
    )
    requests.push({
      url: String(url),
      method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : null,
    })
    if (path === '/app/getAppAccessToken')
      return jsonResponse({ access_token: 'tok-2', expires_in: 7200 })
    if (path === '/users/@me') return jsonResponse({ id: 'bot-openid', username: '机器人资料昵称' })
    if (path === '/gateway') return jsonResponse({ url: 'wss://gateway.test/events' })
    if (path.endsWith('/files')) return jsonResponse(uploadResult)
    if (path.endsWith('/messages'))
      return jsonResponse({ id: 'm-out', timestamp: '2026-11-26T08:00:00Z' })
    return jsonResponse({ message: 'not found' }, 404)
  }

  const spec = createQQOfficialBotSpec({
    ...options,
    appId: 'app-2',
    clientSecret: 'secret-2',
    fetchImpl,
    socketFactory: (url) => {
      assert.equal(url, 'wss://gateway.test/events')
      socket = new FakeGatewaySocket()
      return socket
    },
  })

  const runtime = {
    platform: 'qq',
    log: () => {},
    emitMessage: (message) => messages.push(message),
  }

  return {
    spec,
    runtime,
    requests,
    messages,
    get socket() {
      return socket
    },
  }
}

test('官方机器人：群 @ 消息走 group_openid，回复带 msg_id 与递增 msg_seq', async (t) => {
  const harness = createHarness()
  const bot = await harness.spec.connect({}, harness.runtime)
  t.after(() => harness.spec.disconnect(bot, {}))

  assert.equal(bot.status, 'online')
  assert.equal(bot.selfId, 'bot-openid')
  assert.equal((await bot.getSelf()).name, '机器人资料昵称')
  bot.setSelfId('bot-openid', { username: '网关昵称' })
  assert.equal((await bot.getSelf()).name, '网关昵称')

  harness.socket.push({
    op: 0,
    s: 2,
    t: 'GROUP_AT_MESSAGE_CREATE',
    d: {
      id: 'in-1',
      group_openid: 'group-openid-1',
      content: ' 点歌 稻香',
      author: { member_openid: 'member-1' },
      timestamp: '2026-11-26T08:00:00Z',
    },
  })

  assert.equal(harness.messages.length, 1)
  assert.equal(harness.messages[0].type, 'group')
  assert.equal(harness.messages[0].channelId, 'group-openid-1')
  assert.equal(harness.messages[0].userId, 'member-1')
  assert.equal(harness.messages[0].content, '点歌 稻香')

  await bot.sendMessage('group-openid-1', '收到', { replyTo: 'in-1' })
  await bot.sendMessage('group-openid-1', '马上', { replyTo: 'in-1' })

  const sends = harness.requests.filter((request) =>
    request.url.endsWith('/v2/groups/group-openid-1/messages'),
  )
  assert.equal(sends.length, 2)
  assert.deepEqual(sends[0].body, { content: '收到', msg_type: 0, msg_id: 'in-1', msg_seq: 1 })
  assert.equal(sends[1].body.msg_seq, 2)
})

test('官方机器人：单聊事件用 user_openid 当会话 id', async (t) => {
  const harness = createHarness()
  const bot = await harness.spec.connect({}, harness.runtime)
  t.after(() => harness.spec.disconnect(bot, {}))

  harness.socket.push({
    op: 0,
    s: 2,
    t: 'C2C_MESSAGE_CREATE',
    d: {
      id: 'in-2',
      content: '你好',
      author: { user_openid: 'user-openid-1' },
    },
  })

  assert.equal(harness.messages[0].type, 'private')
  assert.equal(harness.messages[0].channelId, 'user-openid-1')

  await bot.sendPrivateMessage('user-openid-1', '你好呀')
  const send = harness.requests.at(-1)
  assert.equal(send.url, 'https://api.sgroup.qq.com/v2/users/user-openid-1/messages')
  assert.equal(send.body.content, '你好呀')
})

test('异步回复携带触发消息的 ID，交错的私聊与群聊各自计数', async (t) => {
  const harness = createHarness()
  const bot = await harness.spec.connect({}, harness.runtime)
  t.after(() => harness.spec.disconnect(bot, {}))
  const replies = []
  harness.runtime.emitMessage = (message) => {
    replies.push(
      Promise.resolve().then(async () => {
        if (message.type === 'group') await bot.sendMessage(message.channelId, '群回复')
        else await bot.sendPrivateMessage(message.userId, '私聊回复')
        await bot.sendPrivateMessage('another-user', '另一个会话')
      }),
    )
  }
  harness.socket.push({
    op: 0,
    t: 'GROUP_AT_MESSAGE_CREATE',
    d: { id: 'group-in', group_openid: 'group', author: { member_openid: 'member' } },
  })
  harness.socket.push({
    op: 0,
    t: 'C2C_MESSAGE_CREATE',
    d: { id: 'user-in', author: { user_openid: 'user' } },
  })
  await Promise.all(replies)
  const sends = harness.requests.filter((r) => r.url.endsWith('/messages')).map((r) => r.body)
  assert.deepEqual(
    sends.map((r) => [r.msg_id, r.msg_seq]),
    [
      ['group-in', 1],
      ['user-in', 1],
      [undefined, undefined],
      [undefined, undefined],
    ],
  )
})

test('官方机器人：断开后 socket 关闭，发送抛错', async () => {
  const harness = createHarness()
  const bot = await harness.spec.connect({}, harness.runtime)

  await harness.spec.disconnect(bot, {})
  assert.equal(harness.socket.closed, true)
  await assert.rejects(() => bot.sendMessage('group-openid-1', 'hi'))
})

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='

test('send_file 将工作区图片按字节交给官方 QQ，并向工具返回上传结果', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-qq-resend-'))
  const file = join(dir, '原图.png')
  writeFileSync(file, Buffer.from(png, 'base64'))
  const cfg = normalize({
    enabled: true,
    workspaceDir: dir,
    files: { enabled: true, imageByPath: true },
  })
  const ticket = { file_info: 'image-ticket' }
  const { spec, runtime, requests } = createHarness(ticket)
  const bot = await spec.connect({}, runtime)
  t.after(() => spec.disconnect(bot, {}))
  const scope = { platform: 'qq', botId: 'adapter-qq-official' }
  const hub = createHub({
    scope,
    dsh: {},
    getConfig: () => cfg,
    bot: () => bot,
    log: { info() {}, warn() {}, debug() {}, error() {} },
  })
  t.after(() => hub.dispose())
  const chat = {
    kind: 'private',
    userId: 'target',
    chatId: 'private:target#qq/adapter-qq-official',
  }
  const tool = chatToolsFor({ config: cfg, hub, where: { chat } }).find(
    (tool) => tool.name === 'aura-tool-send_file',
  )
  requests.length = 0
  assert.equal((await tool.execute({ file })).ok, true)
  assert.deepEqual(
    requests.map((r) => new URL(r.url).pathname),
    ['/v2/users/target/files', '/v2/users/target/messages'],
  )
  assert.equal(requests[0].body.file_data, png)
  assert.equal(requests[1].body.msg_type, 7)
  ticket.file_info = ''
  requests.length = 0
  const failed = await tool.execute({ file })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /file_info/)
  assert.deepEqual(
    requests.map((r) => new URL(r.url).pathname),
    ['/v2/users/target/files'],
  )
})

test('生图内容在单聊和群聊先上传再发送，保留图文顺序和回复序号', async (t) => {
  const { spec, runtime, requests } = createHarness()
  const bot = await spec.connect({}, runtime)
  t.after(() => spec.disconnect(bot, {}))
  assert.ok(bot.supports('image'))
  for (const [dest, send, prefix] of [
    ['users', 'sendPrivateMessage', 'base64://'],
    ['groups', 'sendMessage', 'data:image/png;base64,'],
  ]) {
    requests.length = 0
    await bot[send](
      'target',
      [
        {
          type: 'message',
          attrs: {},
          children: [
            { type: 'text', attrs: { content: '图来了' } },
            { type: 'image', attrs: { url: prefix + png } },
            { type: 'text', attrs: { content: '画好了' } },
          ],
        },
      ],
      { replyTo: dest },
    )
    assert.deepEqual(
      requests.map((r) => new URL(r.url).pathname),
      ['messages', 'files', 'messages', 'messages'].map(
        (endpoint) => '/v2/' + dest + '/target/' + endpoint,
      ),
    )
    assert.deepEqual(
      requests.map((r) => r.body),
      [
        { msg_type: 0, content: '图来了', msg_id: dest, msg_seq: 1 },
        { file_type: 1, file_data: png, srv_send_msg: false },
        { msg_type: 7, media: { file_info: 'image-ticket' }, msg_id: dest, msg_seq: 2 },
        { msg_type: 0, content: '画好了', msg_id: dest, msg_seq: 3 },
      ],
    )
  }
})

test('QQ 配有内部语音编码器时直接提供语音能力，无需注册独立服务', async (t) => {
  const { spec, runtime, requests } = createHarness(undefined, {
    voiceData: async (url) => {
      assert.equal(url, 'base64://ABCD')
      return 'ABCD'
    },
  })
  const bot = await spec.connect({}, runtime)
  t.after(() => spec.disconnect(bot, {}))
  assert.equal(bot.supports('voice'), true)
  for (const voice of ['<voice url="base64://ABCD"/>', '<silk><voice>base64://ABCD</voice></silk>']) {
    requests.length = 0
    await bot.sendPrivateMessage('u', voice)
    assert.ok(requests.some((r) => r.url.endsWith('/files') && r.body.file_type === 3))
  }
})

test('QQ 官方机器人在单聊和群聊中直接支持原生 Markdown，忽略历史默认关闭字段', async (t) => {
  for (const direct of [true, false]) {
    const { spec, runtime, requests } = createHarness(undefined, direct ? {} : { markdownEnabled: false })
    const bot = await spec.connect({}, runtime)
    t.after(() => spec.disconnect(bot, {}))
    assert.equal(bot.supports('qq:markdown'), true)
    assert.ok(bot.replyElements?.['qq:markdown'])
    assert.equal(bot.supports('markdown'), false)
    assert.equal(bot.supports('quote'), false)
    assert.equal(bot.supports('voice'), false)
    const body = '<message>开头<qq:markdown>**正文**</qq:markdown>结尾</message>'
    if (direct) await bot.sendPrivateMessage('target', body, { replyTo: 'incoming' })
    else await bot.sendMessage('target', body, { replyTo: 'incoming' })
    const sends = requests.filter(r => r.url.endsWith('/' + (direct ? 'users' : 'groups') + '/target/messages')).map(r => r.body)
    assert.deepEqual(sends.map(r => r.msg_type), [0, 2, 0])
    assert.deepEqual(sends[1], {
      markdown: { content: '**正文**' }, msg_type: 2, msg_id: 'incoming', msg_seq: 2,
    })
  }
})

test('图片上传缺少凭据时，先前文字的成功回执不能使图片投递成功', async (t) => {
  const { spec, runtime, requests } = createHarness({})
  const bot = await spec.connect({}, runtime)
  t.after(() => spec.disconnect(bot, {}))
  await assert.rejects(
    bot.sendPrivateMessage('target', [
      { type: 'text', attrs: { content: '正在画' } },
      { type: 'image', attrs: { url: 'base64://' + png } },
    ]),
    /file_info/,
  )
  assert.equal(requests.filter((r) => r.url.endsWith('/messages')).length, 1)
})

test('QQ 网关重复 HELLO 替换心跳，断开后迟到的 HELLO 不会重建任务', async (t) => {
  const harness = createHarness()
  const active = new Map()
  harness.runtime.timers = {
    setInterval(fn, ms) {
      active.set(fn, ms)
      return () => active.delete(fn)
    },
  }
  const bot = await harness.spec.connect({}, harness.runtime)
  t.after(() => harness.spec.disconnect(bot, {}))
  assert.deepEqual([...active.values()], [30000])
  const hello = { op: 10, d: { heartbeat_interval: 10000 } }
  harness.socket.push(hello)
  assert.deepEqual([...active.values()], [10000])
  for (const tick of active.keys()) tick()
  assert.equal(harness.socket.sent.at(-1).op, 1)
  await harness.spec.disconnect(bot, {})
  harness.socket.push(hello)
  assert.equal(active.size, 0)
})

for (const code of [4004, 4006, 4007, 4009, 4900, 4913]) {
  test(`官方机器人关闭码 ${code} 刷新令牌并恢复同一个机器人`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const harness = createHarness()
    const states = []
    harness.runtime.statusChanged = reason => states.push(reason)
    const bot = await harness.spec.connect({}, harness.runtime)
    t.after(() => harness.spec.disconnect(bot, {}))
    const original = harness.socket
    original.emit('close', { code })
    assert.equal(bot.status, 'offline')
    assert.match(states.at(-1), /5 秒后自动重连/)
    t.mock.timers.tick(5000)
    await new Promise(resolve => setImmediate(resolve))
    assert.notEqual(harness.socket, original)
    assert.equal(harness.requests.filter(r => r.url.endsWith('/app/getAppAccessToken')).length, 2)
    assert.equal(harness.socket.sent[0].op, code === 4004 ? 6 : 2)
    if (code === 4004) harness.socket.push({ op: 0, t: 'RESUMED' })
    assert.equal(bot.status, 'online')
    assert.equal(states.at(-1), undefined)
    assert.equal(bot.selfId, 'bot-openid')
  })
}

test('网关掉线、恢复与迟到的旧连接事件只影响原实例', async (t) => {
  const { BotRegistry } = await import('../../src/core/bot/instance/registry.ts')
  const { AdapterRegistry } = await import('../../src/core/bot/adapter/registry.ts')
  const harness = createHarness()
  const bots = new BotRegistry()
  const adapters = new AdapterRegistry({ bots, log() {} })
  t.after(() => adapters.stopAll())
  const states = []
  bots.on('online', (bot) => states.push(bot.status))
  bots.on('offline', () => states.push('offline'))
  const { bot } = await adapters.start(harness.spec)
  const first = harness.socket
  t.mock.timers.enable({ apis: ['setTimeout'] })
  first.emit('close', {})
  first.emit('close', {})
  assert.equal(adapters.list()[0].status, 'offline')
  assert.equal(bots.get(bot.id, 'qq'), bot)
  t.mock.timers.tick(4999)
  assert.equal(harness.socket, first)
  t.mock.timers.tick(1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.notEqual(harness.socket, first)
  harness.socket.push({ op: 0, t: 'RESUMED' })
  first.push({ op: 7 })
  assert.deepEqual(states, ['online', 'offline', 'online'])
  assert.equal(bot.status, 'online')
  harness.socket.emit('close', {})
  await adapters.stopAll()
  assert.deepEqual(states, ['online', 'offline', 'online', 'offline'])
})
