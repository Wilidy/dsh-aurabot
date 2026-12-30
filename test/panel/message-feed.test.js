import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fromOneBot } from '../../packages/adapters/qq/onebot-v11/src/element.ts'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { createHttp } from '../../packages/app/http.ts'
import { createMessageFeed, registerMessageFeed } from '../../packages/app/runtime/message-feed.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { groupMessages, matchingMessages } from '../../client/tabs/system/feed-model.ts'

const bot = { platform: 'telegram', id: 'demo', selfId: '1' }
const msg = { type: 'group', channelId: '42', userId: '2', messageId: 'a', content: 'hello' }

test('只展示发送成功的消息，忽略模拟、排队、失败、取消和重复回执', async () => {
  const feed = createMessageFeed()
  const deliver = createSendEvents(async () => false, (_, event) => feed.sent(event))
  const send = result => deliver(bot, 'private', '8', [
    { type: 'text', attrs: { content: '你好' } },
  ], async () => result)
  for (const result of [false, { ok: false }, { simulated: true }, { queued: true }, { cancelled: true }, { skipped: true }])
    await send(result)
  assert.equal(feed.read('', 0).rows.length, 0)
  await send([{ id: 'a' }, { id: 'a' }])
  const { rows } = feed.read('', 0)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].outgoing, true)
  assert.equal(rows[0].room, '8')
  assert.equal(rows[0].text, '你好')
})

test('实时工作控制限定宿主和当前实例，不暴露目标，旧按钮不能误停后来的工作', async () => {
  const routes = new Map()
  const requests = []
  const job = {
    id: 'b',
    platform: 'telegram',
    botId: 'adapter',
    selfId: 'abcdef',
    room: '@x',
    type: 'channel',
    started: 4000,
    state: '执行中',
  }
  const feed = createMessageFeed()
  let live = true
  registerMessageFeed(
    {
      route: (name, fn) => routes.set(name, fn),
      query: () => ({}),
      readRaw: (req) => Buffer.from(JSON.stringify(req.body)),
    },
    { get: () => ({ admit: (req) => ({ peer: { principal: { kind: req.role } } }) }) },
    feed,
    undefined,
    () =>
      live
        ? [
            {
              ...job,
              control: (pause) => {
                requests.push(pause)
                return true
              },
            },
          ]
        : [],
  )
  const view = routes.get('/panel/messages')
  assert.equal(view({ role: 'guest' }, {}).ok, false)
  assert.deepEqual(view({ role: 'owner' }, {}).work, [job])
  const act = (patch, role = 'owner', method = 'POST') =>
    routes.get('/panel/messages/work')(
      {
        role,
        method,
        body: { ...job, action: 'stop', ...patch },
      },
      {},
    )
  assert.equal((await act({}, 'guest')).ok, false)
  assert.equal((await act({}, 'owner', 'GET')).ok, false)
  for (const key of ['platform', 'botId', 'selfId', 'started', 'room', 'type', 'id', 'action'])
    assert.equal((await act({ [key]: 'changed' })).ok, false)
  assert.equal((await act({ action: 'pause' })).ok, true)
  assert.equal((await act({})).ok, true)
  live = false
  assert.equal((await act({})).ok, false)
  assert.deepEqual(requests, [true, false])
})

test('实时消息按账号与会话去重，忽略自身回声，附件不带原始数据', () => {
  const feed = createMessageFeed()
  feed.receive(bot, msg)
  feed.receive(bot, msg)
  feed.receive(bot, { ...msg, userId: '1', messageId: 'b' })
  feed.receive({ ...bot, id: 'other' }, msg)
  feed.receive({ ...bot, platform: 'qq' }, msg)
  feed.receive(bot, { ...msg, type: 'private', userName: '小明' })
  const first = feed.read('', 0)
  assert.equal(first.rows.length, 4)
  assert.equal(first.rows.at(-1).room, '2')
  assert.equal(first.rows.at(-1).name, '小明')
  feed.sent({ bot, type: 'group', target: { id: '42' }, messageId: 'b', elements: [
    { type: 'text', attrs: { content: 'token=abcdefghi' } },
    { type: 'image', attrs: { src: 'data:image/png;base64,aaaa' } },
    { type: 'quote', attrs: {}, children: [{ type: 'text', attrs: { content: 'private' } }] },
  ] })
  const delta = feed.read(first.epoch, first.seq)
  assert.equal(delta.reset, false)
  assert.equal(delta.rows.length, 1)
  assert.equal(delta.rows[0].text, 'token=*** [图片][引用]')
  assert.equal(delta.rows[0].outgoing, true)
  assert.deepEqual(feed.read(first.epoch, delta.seq).rows, [])
})

test('沙盒收发不进入平台预览，在线但没有会话的真实机器人仍能展开', () => {
  const feed = createMessageFeed()
  const sandbox = { ...bot, platform: 'sandbox', instanceId: 'adapter-sandbox' }
  feed.receive(sandbox, msg)
  feed.sent({ bot: sandbox, type: 'group', target: { id: '42' }, elements: [
    { type: 'text', attrs: { content: '仅在沙盒中显示' } },
  ] })
  assert.equal(feed.read('', 0).seq, 0)
  const bots = groupMessages([bot, sandbox].map(b => ({ ...b, status: 'online' })), [])
  assert.equal(bots.size, 1)
  assert.equal([...bots.values()][0].rooms.size, 0)
})

test('同一账号在两个适配器实例中按配置编号区分，断开后仍然能认出来源', () => {
  const feed = createMessageFeed()
  const instances = [{ id: 'a313be3e-3531-4f5f-8cd2-ae943312bf08' }, { id: '98201219-0df6-492c-9c13-cc32f574be8e' }]
  const config = { ext: { 'adapter-telegram': { instances } } }
  const connections = instances.map(({ id }) => ({
    ...bot, id: 'adapter-telegram@' + id, instanceId: 'adapter-telegram@' + id,
    nickname: '测试账号', status: 'online',
  })).reverse()
  feed.receive(connections[0], msg)
  connections[0].status = 'offline'
  const bots = groupMessages(connections, feed.read('', 0).rows, config)
  assert.deepEqual([...bots.values()].map(row => [row.name, row.online]), [
    ['测试账号（实例 1）', true], ['测试账号（实例 2）', false],
  ])
})

test('跨平台、实例、账号与同号群聊、频道、私聊独立，发送回执保留群名', () => {
  const feed = createMessageFeed()
  for (const b of [bot, { ...bot, id: 'other' }, { ...bot, selfId: '5' }, { ...bot, platform: 'qq' }])
    feed.receive(b, { ...msg, channelName: '开发群', memberName: '小明' })
  feed.receive(bot, { ...msg, type: 'private', userId: '42', content: '私信' })
  feed.receive(bot, { ...msg, type: 'channel', content: '频道' })
  feed.sent({ bot, type: 'group', target: { id: '42' }, elements: [
    { type: 'text', attrs: { content: '收到' } },
  ] })
  const bots = groupMessages([{ ...bot, status: 'online', nickname: '中学' }], feed.read('', 0).rows)
  assert.equal(bots.size, 4)
  const [first, ...others] = bots.values()
  assert.equal(first.name, '中学')
  const rooms = [...first.rooms.values()]
  assert.deepEqual(rooms.map(r => r.type), ['private', 'channel', 'group'])
  assert.equal(rooms[2].name, '开发群')
  assert.deepEqual(rooms[2].messages.map(m => m.text), ['hello', '收到'])
  assert.equal(rooms[2].received, 1)
  assert.equal(matchingMessages(rooms[2], '小明').length, 1)
  assert.equal(matchingMessages(rooms[2], '私信').length, 0)
  assert.ok(others.every(b => !b.rooms.has(rooms[2].key)))
})

test('实时消息只保留最近 500 条，游标过期或框架重启后重新同步', () => {
  const feed = createMessageFeed()
  const { epoch } = feed.read('', 0)
  for (let i = 0; i < 501; i++)
    feed.receive(bot, { ...msg, messageId: String(i), content: 'x'.repeat(4096) })
  const latest = feed.read(epoch, 0)
  assert.equal(latest.reset, true)
  assert.equal(latest.rows.length, 500)
  assert.equal(latest.rows[0].seq, 2)
  assert.equal(latest.rows[0].text.length, 1025)
  feed.receive(bot, { ...msg, messageId: '0' })
  assert.equal(feed.read(epoch, 501).rows.length, 1)
  feed.clear()
  const empty = feed.read(epoch, 502)
  assert.equal(empty.reset, true)
  assert.notEqual(empty.epoch, epoch)
  assert.deepEqual(empty.rows, [])
})

test('实时附件按原顺序呈现，不泄露地址或原始内容，只有宿主所有者可分段读取', async () => {
  const feed = createMessageFeed()
  const routes = new Map()
  const ctx = { effect: fn => fn(), webServer: { register: r => routes.set(r.path, r.handler) } }
  const http = createHttp({ ctx, prefix: '/aurabot/api', getConfig: () => ({ enabled: true }), log: console })
  registerMessageFeed(http, ctx, feed)
  const jpeg = readFileSync(new URL('../../data/assets/dafeiyu.jpg', import.meta.url))
  const video = Buffer.from('000000186674797069736f6d00000200', 'hex')
  feed.receive(bot, { ...msg, elements: [
    { type: 'text', attrs: { content: '前' } },
    { type: 'img', attrs: { src: 'data:image/jpeg;base64,' + jpeg.toString('base64') } },
    { type: 'text', attrs: { content: '后' } },
    { type: 'video', attrs: { file: 'base64://' + video.toString('base64') } },
    { type: 'image', attrs: { url: 'https://example.org/a?secret=abc' } },
    { type: 'image', attrs: { file: 'file:///etc/hosts' } },
  ] })
  const row = feed.read('', 0).rows[0]
  assert.doesNotMatch(JSON.stringify(row), /base64|secret|example.org|hosts/)
  assert.deepEqual(row.parts.map(p => p.kind || p), ['前', 'image', '后', 'video', 'image', '[图片]'])
  const imageId = row.parts[1].id, videoId = row.parts[3].id
  async function request(id, range, kind = 'owner') {
    const path = '/aurabot/api/panel/messages/media'
    const req = { method: 'GET', url: path + '?id=' + id, headers: { host: '127.0.0.1:5099', range } }
    const headers = {}
    const res = { headers, setHeader(k, v) { headers[k.toLowerCase()] = v }, end(v) { this.body = v } }
    await routes.get(path)(req, res, { principal: { kind } })
    return res
  }
  assert.equal((await request(imageId, undefined, 'guest')).statusCode, 403)
  assert.equal((await request('not-an-id')).statusCode, 404)
  const image = await request(imageId)
  assert.equal(image.headers['content-type'], 'image/jpeg')
  assert.deepEqual(image.body, jpeg)
  const clip = await request(videoId, 'bytes=2-5')
  assert.equal(clip.statusCode, 206)
  assert.equal(clip.headers['content-type'], 'video/mp4')
  assert.equal(clip.headers['content-range'], 'bytes 2-5/16')
  assert.deepEqual(clip.body, video.subarray(2, 6))
  assert.deepEqual((await request(videoId, 'bytes=-2')).body, video.subarray(-2))
  assert.equal((await request(videoId, 'bytes=16-')).statusCode, 416)
  feed.clear()
  assert.equal((await request(imageId)).statusCode, 404)
})

test('OneBot 语音按需取回，合并并发播放请求，禁止跨账号回取，淘汰后释放', async () => {
  const feed = createMessageFeed()
  let calls = 0
  const wav = buildWav(new Int16Array(32), 16000)
  const qq = { ...bot, platform: 'qq', async internal(action, params) {
    calls++
    assert.equal(action, 'get_record')
    assert.equal(params.file, 'demo.amr')
    return { base64: wav.toString('base64') }
  } }
  feed.receive(qq, { ...msg, elements: fromOneBot([{ type: 'record', data: { file: 'demo.amr' } }]) })
  const id = feed.read('', 0).rows[0].parts[0].id
  assert.equal(calls, 0)
  await assert.rejects(feed.attachment(id, false, () => ({ ...qq, selfId: 'another' })))
  const read = () => feed.attachment(id, false, () => qq)
  const [first, second] = await Promise.all([read(), read()])
  assert.equal(first.mime, 'audio/wav')
  assert.deepEqual(first.bytes, wav)
  assert.equal(first, second)
  assert.equal(await read(), first)
  assert.equal(calls, 1)
  for (let i = 0; i < 500; i++) feed.receive(qq, { ...msg, messageId: String(i) })
  assert.equal(await read(), undefined)
})

test('Telegram 只有文件 ID 时，按当前会话取回 data URL 并识别实际视频格式', async () => {
  const feed = createMessageFeed()
  const movie = Buffer.from('1a45dfa300000000', 'hex')
  feed.receive(bot, { ...msg, elements: [{ type: 'video', attrs: { fileId: 'movie' } }] })
  const video = feed.read('', 0).rows[0].parts[0]
  const result = await feed.attachment(video.id, false, () => ({
    ...bot,
    async getFileUrl(room, file, type) {
      assert.deepEqual([room, file.id, type], ['42', 'movie', 'group'])
      return 'data:application/octet-stream;base64,' + movie.toString('base64')
    },
  }))
  assert.equal(result.mime, 'video/webm')
  assert.deepEqual(result.bytes, movie)
})

test('OneBot 实时预览区分平台表情、备注和正文，引用只读本群原文', () => {
  const feed = createMessageFeed()
  const qq = { ...bot, platform: 'qq' }
  feed.receive(qq, { ...msg, memberName: '甲', content: '本群消息' })
  feed.receive(qq, { ...msg, channelId: 'other', content: '其他群消息' })
  const elements = fromOneBot([
    { type: 'reply', data: { id: 'a' } },
    { type: 'at', data: { qq: '2', name: '甲' } },
    { type: 'face', data: { id: '74' } },
    { type: 'image', data: { url: 'https://example.org/test.gif', sub_type: 1, summary: '[螳螂投手]' } },
    { type: 'text', data: { text: '[螳螂投手]' } },
  ])
  feed.receive(qq, { ...msg, elements, messageId: 'b' })
  const row = feed.read('', 0).rows.at(-1)
  assert.deepEqual(row.parts.map(p => p.kind), ['quote', 'at', 'face', 'image'])
  assert.equal(row.parts[0].text, '本群消息')
  assert.equal(row.parts[0].sender, '甲')
  assert.equal(row.parts[1].name, '甲')
  assert.equal(row.parts[2].emoji, '🌞')
  assert.doesNotMatch(JSON.stringify(row), /螳螂投手|其他群消息|example.org/)
})

test('群聊发送限定当前记录和所有者，按文本和附件发送，不能伪造目标或复用过期记录', async () => {
  const feed = createMessageFeed()
  const calls = []
  const online = {
    ...bot, status: 'online',
    async sendMessage(id, nodes) { calls.push([id, nodes]); return { id: 'ok' } },
    async getMessage(channelId, id) { return { id, channelId, userName: '甲', content: '旧消息' } },
    async getUser(id) { return { id, name: '乙' } },
  }
  const actions = new Map()
  registerMessageFeed({
    route: (path, handler) => actions.set(path, handler), readRaw: req => Buffer.from(JSON.stringify(req.body)),
    query: req => req.query,
  }, { get: () => ({ admit: req => ({ peer: { principal: { kind: req.role } } }) }) }, feed, () => online)
  feed.receive(bot, { ...msg, elements: fromOneBot([
    { type: 'reply', data: { id: 'older' } }, { type: 'at', data: { qq: '2' } },
  ]) })
  const { epoch, seq } = feed.read('', 0)
  const send = (extra, role = 'owner') => actions.get('/panel/messages/send')({
    role, method: 'POST', body: { epoch, seq, room: '42', text: '<at id="123"/>', ...extra },
  }, {})
  const detail = index => actions.get('/panel/messages/detail')({ role: 'owner', query: { epoch, seq, index } }, {})
  assert.equal((await detail(0)).text, '旧消息')
  assert.equal((await detail(1)).name, '乙')
  assert.equal((await send({}, 'guest')).ok, false)
  assert.equal((await send({ room: '99' })).ok, false)
  online.selfId = 'another'
  assert.equal((await send({})).ok, false)
  online.selfId = bot.selfId
  const files = ['image/png', 'audio/mpeg', 'video/mp4', 'application/pdf'].map((mime, i) =>
    ({ name: 'test' + i, data: 'data:' + mime + ';base64,YWJj' }))
  assert.equal((await send({ files })).ok, true)
  assert.equal(calls[0][0], '42')
  assert.deepEqual(calls[0][1].map(n => n.type), ['text', 'image', 'voice', 'video', 'file'])
  assert.equal(calls[0][1][0].attrs.content, '<at id="123"/>')
  assert.match((await send({ files: [{ name: 'test', data: 'file:///test' }] })).message, /本地/)
  feed.clear()
  assert.equal((await send({})).ok, false)
  assert.equal(calls.length, 1)
})

test('同一登录名下同号频道按服务器区分，缺少服务器的回执不能混入另一个服务器', () => {
  const feed = createMessageFeed()
  const first = { ...msg, type: 'channel', guildId: 'dc:a' }
  feed.receive(bot, first)
  feed.sent({ bot, type: 'channel', target: { id: '42' }, elements: [{ type: 'text', attrs: { content: 'hi' } }] })
  const rooms = () => [...groupMessages([], feed.read('', 0).rows).values()][0].rooms
  assert.equal(rooms().size, 1)
  feed.receive(bot, { ...first, guildId: 'dc:b', content: 'another' })
  assert.equal(rooms().size, 3)
  const all = [...rooms().values()]
  assert.equal(all.find(r => r.guildId === 'dc:a').messages.length, 1)
  assert.equal(all.find(r => r.guildId === 'dc:b').messages[0].text, 'another')
  assert.ok(all.find(r => !r.guildId).messages[0].outgoing)
})

test('处理记录仅随原消息传递，合并回复同步更新，复用消息 ID 不串记录', async () => {
  const { beginReceipt, linkReceipt, readReceipt, recordStep, recordDelivery } =
    await import('../../src/core/message/receipt.ts')
  const a = { ...msg }, b = { ...msg }, c = { ...msg }
  const row1 = {}, row2 = {}, row3 = {}, session = {}, batch = {}
  beginReceipt(a, row1)
  beginReceipt(b, row2)
  beginReceipt(c, row3)
  linkReceipt(a, session)
  recordStep(session, '群聊呼叫')
  linkReceipt(session, batch)
  linkReceipt(b, batch, true)
  recordStep(batch, '已合并')
  recordStep(batch, '已合并')
  recordDelivery(batch, { failed: true, sent: true })
  assert.deepEqual(readReceipt(row1).steps, ['群聊呼叫', '已合并', '部分发送失败'])
  assert.deepEqual(readReceipt(row2).steps, ['已合并', '部分发送失败'])
  assert.deepEqual(readReceipt(row3), {})
  assert.deepEqual(a, msg)
  assert.deepEqual(batch, {})
})
