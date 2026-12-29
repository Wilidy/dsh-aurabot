import { gzipSync } from 'node:zlib'
import undici from 'undici'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { accountFile, writeSession } from '../../packages/modules/bilibili/session.ts'
import { createBilibiliService } from '../../packages/modules/bilibili/service.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { h } from '../../src/core/message/element/element.ts'
import { wrapAdapterBot } from '../../src/core/bot/instance/bot.ts'
import { roomKey, targetOfRoom } from '../../src/core/bot/room.ts'
import { MessagingBot } from '../../packages/adapters/messaging.ts'
import { apply as bilibili } from '../../packages/adapters/bilibili/src/plugin.ts'
import { unreadDirectMessages } from '../../packages/adapters/bilibili/src/dm.ts'
import { biliQrFailureMessage, startBiliQr } from '../../packages/adapters/bilibili/src/qr.ts'
import { qqScanSessions } from '../../packages/adapters/qq/qq-official/src/qr.ts'
import { setTimeout as delay } from 'node:timers/promises'

test('Yunhu webhook dispatches private and group messages and encodes A2UI audio', async (t) => {
  const { apply } = await import('../../packages/adapters/yunhu/src/plugin.ts')
  const incoming = [],
    outgoing = []
  const events = []
  let handler, bot
  const stop = new AbortController()
  t.after(() => stop.abort())
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    if (new URL(input).pathname.endsWith('/bot/info'))
      return Response.json({ code: 1, data: { botId: 'self', nickname: 'bot' } })
    outgoing.push(JSON.parse(init.body))
    return Response.json({ code: 1, data: { messageInfo: { msgId: 'receipt' } } })
  })
  const ctx = {
    on() {},
    instanceId: 'instance',
    server: {
      post(path, fn) {
        assert.equal(path, '/yunhu')
        handler = fn
        return () => {
          handler = undefined
        }
      },
      body: (req) => req.body,
      query: (req) => req.query,
    },
    async adapter(spec) {
      bot = await spec.connect(
        {},
        {
          signal: stop.signal,
          emitMessage: (m) => incoming.push(m),
          emitEvent: (...args) => events.push(args),
        },
      )
    },
  }
  await apply(ctx, {
    type: 'webhook',
    path: '/yunhu',
    webhookKey: 'test',
    token: 'test',
    endpoint: 'https://example.com',
    uploadTimeout: 5,
  })
  for (const type of ['bot', 'group'])
    await handler({
      query: { key: 'test' },
      body: {
        header: { eventType: 'message.receive.normal' },
        event: {
          message: { chatType: type, content: { text: 'hello' }, msgId: 'x' },
          sender: { senderId: 'user' },
          chat: { chatId: 'group-id' },
        },
      },
    })
  assert.deepEqual(
    incoming.map((m) => [m.type, m.channelId]),
    [
      ['private', 'user'],
      ['group', 'group-id'],
    ],
  )
  assert.equal(bot.supports('quote'), true)
  assert.equal(bot.supports('button'), true)
  assert.equal(bot.supports('yunhu:markdown'), true)
  await bot.sendPrivateMessage('user', h.voice('https://example.com/voice.mp3'))
  assert.equal(outgoing[0].recvType, 'user')
  assert.equal(outgoing[0].contentType, 'a2ui')
  assert.match(outgoing[0].content.text, /AudioPlayer/)
  await handler({
    query: { key: 'test' },
    body: {
      header: { eventType: 'message.receive.normal' },
      event: {
        sender: { senderId: 'user' },
        message: {
          chatType: 'bot',
          msgId: 'pic',
          content: { imageUrl: 'https://chat-img.jwznb.com/photo.jpg', imageKey: 'native-image' },
        },
      },
    },
  })
  const image = incoming.at(-1).elements[0]
  assert.equal(
    new URL(image.attrs.url).searchParams.get('url'),
    'https://chat-img.jwznb.com/photo.jpg',
  )
  await bot.sendPrivateMessage('user', [image])
  assert.deepEqual(outgoing.at(-1).content, { imageKey: 'native-image' })
  await handler({
    query: { key: 'test' },
    body: {
      header: { eventType: 'bot.shortcut.menu' },
      event: { chatType: 'group', chatId: 'g', senderId: 'u', menuId: 'menu' },
    },
  })
  assert.equal(events[0][0], 'interaction/button')
  assert.equal(events[0][1].button.id, 'menu')
  await bot.sendMessage('group:g', h('yunhu:markdown', {}, [h.text('**hello**')]))
  assert.equal(outgoing.at(-1).contentType, 'markdown')
  assert.equal(outgoing.at(-1).content.text, '**hello**')
  await bot.internal('setBoard', { chatId: 'private:u', contentType: 'text', content: 'hello' })
  assert.equal(outgoing.at(-1).chatId, 'u')
  assert.equal(outgoing.at(-1).chatType, 'user')
  stop.abort()
  assert.equal(handler, undefined)
})

test('IIROSE native room and private messages map to separate targets', async (t) => {
  const { apply } = await import('../../packages/adapters/iirose/src/plugin.ts')
  const stop = new AbortController()
  t.after(() => stop.abort())
  let socket, bot
  const sent = [],
    incoming = []
  const logs = []
  class MockSocket {
    readyState = 1
    constructor() {
      socket = this
      queueMicrotask(() => this.onopen())
    }
    send(data) {
      const text = Buffer.from(data).toString()
      if (text.startsWith('*'))
        queueMicrotask(() => this.onmessage({ data: Buffer.from('%*"welcome') }))
      else sent.push(text.startsWith('{') ? JSON.parse(text) : text)
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }
  const original = undici.WebSocket
  undici.WebSocket = MockSocket
  t.after(() => {
    undici.WebSocket = original
  })
  const ctx = {
    instanceId: 'instance',
    on() {},
    async adapter(spec) {
      bot = await spec.connect(
        {},
        {
          signal: stop.signal,
          emitMessage: (m) => incoming.push(m),
          log: (line) => logs.push(line),
        },
      )
    },
  }
  await apply(ctx, {
    usename: 'example',
    timeout: 100,
    roomId: 'room',
    uid: 'self',
    password: 'synthetic',
    color: '#123456',
    loginRequestTimeout: 2,
    maxRetryInterval: 1,
    sessionCacheSize: 50,
  })
  const receive = (text) => socket.onmessage({ data: Buffer.from(text) })
  receive('"1>avatar>U>public>4>5>6>7>alice>9>10')
  receive('""1>bob>B>avatar>private>5>6>7>0>9>11')
  await new Promise(setImmediate)
  assert.deepEqual(
    incoming.map((m) => [m.type, m.channelId, m.content]),
    [
      ['group', 'room', 'public'],
      ['private', 'bob', 'private'],
    ],
  )
  assert.equal((await bot.getMessage('bob', '11')).content, 'private')
  receive(
    Buffer.concat([
      Buffer.from([1]),
      gzipSync(
        '"2>avatar>U>A&amp;B [https://example.test/a.png#e]>4>5>6>7>alice>9>9123456789012345678',
      ),
    ]),
  )
  receive('"1>avatar>U>history>4>5>6>7>alice>9>90<1>avatar>U>earlier>4>5>6>7>alice>9>91')
  await new Promise(setImmediate)
  assert.equal(incoming.length, 3)
  assert.equal(incoming[2].messageId, '9123456789012345678')
  assert.deepEqual(
    incoming[2].elements.map((e) => e.type),
    ['text', 'image'],
  )
  assert.equal(incoming[2].elements[0].attrs.content, 'A&B ')
  assert.equal(incoming[2].elements[1].attrs.sticker, true)
  assert.equal((await bot.getMessage('room', '90')).content, 'history')
  const profile = bot.internal('getSelfInfo')
  const fields = Array(18).fill('')
  fields[0] = 'example'
  fields[14] = 'self'
  receive('$?1"' + fields.join('"'))
  assert.equal((await profile).uid, 'self')
  const first = bot.internal('getRoomMaxUsers'),
    second = bot.internal('getRoomMaxUsers')
  receive('am6120')
  receive('am6140')
  assert.deepEqual(await Promise.all([first, second]), [120, 140])
  const unlimited = bot.internal('getRoomMaxUsers')
  assert.equal(sent.at(-1), '!h6["0"]')
  receive('am6')
  assert.equal(await unlimited, null)
  assert.ok(!logs.some((line) => line.includes('上限未知')))
  assert.equal(await bot.internal('getRoomMaxUsers'), null)
  assert.ok(logs.some((line) => line.includes('未收到 am6 回执，上限未知')))
  assert.equal(incoming.length, 3)
  const now = Math.floor(Date.now() / 1000)
  receive(
    '"' + now + '>avatar>U>live>4>5>6>7>alice>9>93<' + now + '>avatar>U>first>4>5>6>7>alice>9>92',
  )
  await new Promise(setImmediate)
  assert.deepEqual(
    incoming.slice(3).map((m) => m.content),
    ['first', 'live'],
  )
  sent.length = 0
  assert.equal(bot.supports('iirose:markdown'), true)
  assert.equal(bot.supports('sharp'), true)
  assert.equal(bot.supports('file'), false)
  await bot.sendMessage('room', 'hello')
  await bot.sendPrivateMessage('bob', 'hi')
  assert.deepEqual(
    sent.map((m) => [m.g, m.m]),
    [
      [undefined, 'hello'],
      ['bob', 'hi'],
    ],
  )
  await bot.sendMessage('room', [h.text('图'), h.image('https://example.test/a.png')])
  assert.equal(sent.at(-1).m, '图[https://example.test/a.png#e]')
  await bot.deleteMessage('private:bob', '11')
  assert.equal(sent.at(-1), 'v0*bob#11')
  receive('v0*bob\"self_11')
  await new Promise(setImmediate)
  await assert.rejects(bot.getMessage('bob', '11'))
  receive('"3>avatar>U>http://127.0.0.1/a.png https://example.test/b.png>4>5>6>7>alice>9>999')
  await new Promise(setImmediate)
  assert.ok(incoming.at(-1).elements.every((e) => e.type === 'text'))
})

test('native channel IDs survive session storage and outbound delivery', async () => {
  let destination
  const bot = new MessagingBot('github', 'instance', 'self', 'robot', ['text'], async (id) => {
    destination = id
  })
  const api = wrapAdapterBot(bot, { allowed: () => true, log() {} })
  for (const id of [
    'discussion:owner/repo#27',
    'pull_request:owner/repo#28',
    'issue:修复/%23',
    'private:123',
    '123',
  ]) {
    const target = { platform: 'github', botId: 'instance', type: 'channel', id }
    assert.deepEqual(targetOfRoom(roomKey(target)), target)
    await api.sendMessage(id, 'test')
    assert.equal(destination, id)
  }
})

test('Bilibili QR session delivers credentials only to the matching server-side wizard', async (t) => {
  const result = (data) => Response.json({ code: 0, data })
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('generate')
      ? result({ url: 'https://example.com/scan', qrcode_key: 'ticket' })
      : result({
          code: 0,
          url: 'https://example.com/?DedeUserID=42&SESSDATA=a%252Cb&bili_jct=csrf',
        }),
  )
  const scans = qqScanSessions(startBiliQr)
  t.after(() => scans.dispose())
  const wizard = 'a'.repeat(32)
  const id = scans.start(wizard, async (ticket) => {
    assert.equal(scans.credentials(ticket, 'wrong'), undefined)
    assert.match(scans.credentials(ticket, wizard).clientSecret, /SESSDATA=a%2Cb/)
    return { ok: true, instance: 'test' }
  })
  for (let i = 0; i < 80 && !scans.status(id).instance; i++) await delay(50)
  assert.equal(scans.status(id).instance, 'test')
  assert.equal(scans.credentials(id, wizard), undefined)
  assert.doesNotMatch(JSON.stringify(scans.status(id)), /SESSDATA|bili_jct|csrf/)
})

test('Bilibili QR confirmation reads Set-Cookie even when the redirect contains no credentials', async (t) => {
  const headers = new Headers()
  for (const value of [
    'SESSDATA=a%2Cb==; Path=/; HttpOnly',
    'bili_jct=csrf; Path=/',
    'DedeUserID=42; Path=/',
    'ignored=ignored; Path=/',
  ])
    headers.append('set-cookie', value)
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('generate')
      ? Response.json({ code: 0, data: { url: 'https://example.com/scan', qrcode_key: 'test' } })
      : Response.json({ code: 0, data: { code: 0, url: '' } }, { headers }),
  )
  const login = await new Promise((resolve, reject) => {
    const stop = startBiliQr({ onSuccess: resolve, onFailure: reject })
    t.after(stop)
  })
  assert.deepEqual(login, [
    { appId: '42', appSecret: 'SESSDATA=a%2Cb==; bili_jct=csrf; DedeUserID=42' },
  ])
})

test('Bilibili wizard reports incomplete authorization without echoing a credential', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).endsWith('generate')
      ? Response.json({ code: 0, data: { url: 'https://example.com/scan', qrcode_key: 'test' } })
      : Response.json(
          { code: 0, data: { code: 0, url: '' } },
          { headers: { 'set-cookie': 'SESSDATA=private-token' } },
        ),
  )
  const scans = qqScanSessions(startBiliQr, biliQrFailureMessage)
  t.after(() => scans.dispose())
  const id = scans.start('b'.repeat(32), () => assert.fail())
  for (let i = 0; i < 80 && scans.status(id).phase !== 'failed'; i++) await delay(50)
  assert.match(scans.status(id).message, /登录凭据不完整/)
  assert.doesNotMatch(JSON.stringify(scans.status(id)), /private-token|SESSDATA/)
})

test('Bilibili DMs page by exact sparse sequence numbers and retain only eligible offline messages', async () => {
  const seq = ['100', '2500000000000000', '90071992547409999', '90071992547410000']
  const rows = seq.map((msg_seqno, i) => ({ msg_seqno, timestamp: i < 2 ? 1 : 3 }))
  const session = { ack_seqno: seq[0], max_seqno: seq[3], unread_count: 3 }
  for (const [cursor, ignoreOffline, expected] of [
    [0n, false, seq.slice(1)],
    [0n, true, seq.slice(2)],
    [BigInt(seq[2]), false, seq.slice(3)],
  ]) {
    const bounds = []
    const pending = await unreadDirectMessages(
      session,
      cursor,
      2,
      ignoreOffline,
      async (before) => {
        bounds.push(before)
        const messages = rows
          .filter((row) => BigInt(row.msg_seqno) < before)
          .reverse()
          .slice(0, 2)
        return { messages, has_more: 1 }
      },
    )
    assert.deepEqual(
      pending.map((row) => row.msg_seqno),
      expected,
    )
    assert.deepEqual(bounds, cursor ? [BigInt(seq[3]) + 1n] : [BigInt(seq[3]) + 1n, BigInt(seq[2])])
  }
})

test('Bilibili DM polling, filtering and sending work while comment feeds are rate limited', async (t) => {
  const incoming = [],
    outgoing = []
  let resolvePage
  const delivered = new Promise((resolve) => {
    resolvePage = resolve
  })
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    const ok = (data) => Response.json({ code: 0, data })
    if (url.pathname.endsWith('/nav'))
      return ok({
        isLogin: true,
        mid: 42,
        uname: '测试',
        wbi_img: { img_url: 'https://img/a.png', sub_url: 'https://img/b.png' },
      })
    if (url.pathname.startsWith('/x/msgfeed/'))
      return new Response('', { status: 429, headers: { 'retry-after': '60' } })
    if (url.pathname.endsWith('/new_sessions'))
      return ok({
        session_list: [
          { session_type: 1, talker_id: 777, unread_count: 1, max_seqno: 1 },
          { session_type: 2, talker_id: 555, unread_count: 1, max_seqno: 1 },
          {
            session_type: 1,
            talker_id: 123,
            unread_count: 0,
            ack_seqno: 2694436475633680,
            max_seqno: 2694436475633680,
            session_ts: Date.now() * 1000,
          },
        ],
      })
    if (url.pathname.endsWith('/fetch_session_msgs')) {
      assert.equal(url.searchParams.get('talker_id'), '123')
      return new Response(
        `{"code":0,"data":{"messages":[{"msg_key":1234567890123456789,"msg_seqno":2694436475633680,"msg_type":1,"timestamp":${Math.floor(Date.now() / 1000)},"sender_uid":123,"receiver_id":42,"content":"{\\"content\\":\\"hello\\"}"}]}}`,
      )
    }
    if (url.pathname === '/x/web-interface/view') {
      assert.equal(url.searchParams.get('bvid'), 'BV1xx411c7mD')
      assert.ok(options.headers.get('Cookie'))
      return ok({ bvid: 'BV1xx411c7mD', title: '视频' })
    }
    if (url.pathname.endsWith('/upload_bfs')) {
      assert.equal(await options.body.get('file_up').text(), 'image')
      return ok({ image_url: 'https://img/result.png', image_width: 1, image_height: 1 })
    }
    assert.match(url.pathname, /send_msg$/)
    assert.match(url.searchParams.get('w_rid'), /^[a-f0-9]{32}$/)
    assert.equal(options.body.get('msg[receiver_id]'), '123')
    outgoing.push(JSON.parse(options.body.get('msg[content]')))
    return ok({ msg_key: 'receipt' })
  })
  const stop = new AbortController()
  t.after(() => stop.abort())
  let bot
  const root = tempV2Dir(join(tmpdir(), 'aurabot-bili-session-'))
  writeSession(accountFile('42', root), 'bili_jct=csrf')
  await bilibili(
    {
      require: () => createBilibiliService({ signal: stop.signal }, root),
      instanceId: 'test',
      dataDir: (...parts) => join(root, ...parts),
      on() {},
      async adapter(spec) {
        bot = await spec.connect(
          {},
          {
            signal: stop.signal,
            emitMessage(m) {
              incoming.push(m)
              resolvePage()
            },
          },
        )
      },
    },
    {
      selfId: '42',
      nestedblocked: { blockedUids: [{ uid: '777' }] },
      requestTimeout: 3000,
      pollInterval: 60000,
      maxCacheSize: 100,
      ignoreOfflineMessages: false,
    },
  )
  await Promise.race([
    delivered,
    delay(1000, null, { ref: false }).then(() => {
      throw Error('no message')
    }),
  ])
  assert.equal(incoming.length, 1)
  assert.equal(incoming[0].channelId, '123')
  assert.equal(incoming[0].messageId, '1234567890123456789')
  assert.equal((await bot.getMessageList('private:123'))[0].id, incoming[0].messageId)
  assert.equal((await bot.internal('getVideoInfo', { bvid: 'BV1xx411c7mD' })).title, '视频')
  const wrapped = wrapAdapterBot(bot, {
    allowed: () => true,
    log() {},
    speak: () => assert.fail('unexpected TTS'),
  })
  await wrapped.sendMessage('private:123', [
    h('voice', {}, [h.text('你好')]),
    h.image('data:image/png;base64,aW1hZ2U='),
  ])
  assert.equal(outgoing.length, 1, '未注册语音渲染器时不发送 voice 包裹的文字')
  assert.equal(outgoing[0].url, 'https://img/result.png')
  await assert.rejects(() => wrapped.sendMessage('group:123', 'test'), /UID/)
})
