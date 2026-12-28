import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { createHub, qqBot } from '../helpers/hub.js'
import { normalize } from '../../src/core/config/index.ts'
import { OneBotError } from '../../packages/adapters/qq/onebot-v11/src/client.ts'

process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-outbox-'))

const { createOutbox } = await import('../../packages/modules/chat/delivery/outbox.ts')
const { createChatGateway } = await import('../../packages/app/runtime/chat-gateway.ts')
const log = { info() {}, warn() {}, debug() {} }
const text = (content) => [{ type: 'text', attrs: { content } }]

function make(o = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-outbox-case-'))
  return createOutbox({ log, now: () => 1_000_000, file: join(dir, 'outbox', 'queue.json'), ...o })
}

test('一个机器人补发阻塞时，其他机器人仍可独立补发，不重复启动同一队列', async () => {
  const wait = Promise.withResolvers()
  const calls = []
  const hubs = ['a', 'b'].map(id => ({
    bot: () => ({ platform: 'qq', id, selfId: id, status: 'online' }),
    async flushOutbox() {
      calls.push(id)
      if (id === 'a') await wait.promise
      return { sent: 0 }
    },
  }))
  const gateway = createChatGateway({
    logger: { child: () => log }, ctx: { effect() {} }, engines: () => ({ list: () => hubs }),
  })
  const first = gateway.flushOutbox()
  await new Promise(resolve => setImmediate(resolve))
  const second = gateway.flushOutbox()
  const beforeRelease = calls.slice()
  wait.resolve()
  await Promise.all([first, second])
  assert.deepEqual(beforeRelease, ['a', 'b', 'b'])
})

test('补发只确认实际送达，取消、跳过、模拟和二次入队不记成功', async () => {
  const q = make()
  const receipts = [false, null, { cancelled: true }, { simulated: true }, { skipped: true },
    { queued: true }, { ok: false }, { message_id: 'sent' }]
  for (const index of receipts.keys())
    q.add({ message: text(String(index)), chatId: 'g:1', note: String(index) })
  const confirmed = []
  const summary = await q.flush(async item => receipts[Number(item.note)], undefined,
    (_, receipt) => confirmed.push(receipt))
  assert.deepEqual(summary, { sent: 1, dropped: 7, left: 0 })
  assert.deepEqual(confirmed, [{ message_id: 'sent' }])
})

test('确定没发出去的消息入队，连上后补发并删除', async () => {
  let now = 1_000_000
  const q = make({ now: () => now })
  assert.equal(
    q.add({ message: text('hi'), chatId: 'private:1#qq/adapter-onebot', note: '回复' }).ok,
    true,
  )
  assert.equal(q.status().count, 1)
  let calls = 0
  const deliveries = []
  const report = (item, result) => deliveries.push([item.chatId, result.message_id])
  const failed = await q.flush(
    async () => {
      calls++
      throw Object.assign(new Error('ECONNREFUSED'), { transport: true })
    },
    () => true,
    report,
  )
  assert.equal(calls, 1)
  assert.equal(failed.left, 1)
  assert.deepEqual(deliveries, [])
  now += 2_000
  const ok = await q.flush(
    async () => {
      calls++
      return { message_id: 9 }
    },
    () => true,
    report,
  )
  assert.equal(ok.sent, 1)
  assert.equal(q.status().count, 0)
  assert.deepEqual(deliveries, [['private:1#qq/adapter-onebot', 9]])
})

test('超时/不确定的发送直接丢弃，避免重复', async () => {
  const q = make()
  q.add({ message: text('x'), chatId: 'private:1#qq/adapter-onebot', note: '可能已发出' })
  const r = await q.flush(async () => {
    throw Object.assign(new Error('超时'), { uncertain: true })
  })
  assert.equal(r.dropped, 1)
  assert.equal(q.status().count, 0)
})

test('过期消息不补发', async () => {
  let now = 2_000_000
  const q = make({ now: () => now })
  q.add({
    message: text('x'),
    chatId: 'group:1#qq/adapter-onebot',
    kind: 'proactive',
    note: '过期',
  })
  now += 61_000
  const r = await q.flush(async () => {
    throw new Error('不应该调用')
  })
  assert.equal(r.sent, 0)
  assert.equal(q.status().count, 0)
})

test('队列落盘可恢复，媒体和空消息不入队', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-outbox-file-'))
  const file = join(dir, 'outbox', 'queue.json')
  const q = createOutbox({ log, file })
  assert.equal(q.add({ message: [], chatId: 'group:1#qq/adapter-onebot' }).ok, false)
  assert.equal(
    q.add({
      message: [{ type: 'image', attrs: { url: 'x' } }],
      chatId: 'group:1#qq/adapter-onebot',
    }).ok,
    false,
  )
  q.add({ message: text('a'), chatId: 'group:1#qq/adapter-onebot' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1)
  assert.equal(createOutbox({ log, file }).status().count, 1)
})

test('模式改变后旧 AI 群回复不补发；模块消息仍补发', async () => {
  const q = make(),
    calls = []
  q.add({ message: text('结果'), chatId: 'group:30000003#qq/adapter-onebot', incomingReply: true })
  q.add({ message: text('结果'), chatId: 'group:30000003#qq/adapter-onebot' })
  const result = await q.flush(
    async (item) => calls.push(item),
    (item) => !item.incomingReply,
  )
  assert.equal(result.dropped, 1)
  assert.equal(result.sent, 1)
  assert.equal(calls.length, 1)
})

test('主动发言带来路，补发回调能看到原消息', async () => {
  const q = make()
  const message = text('刚看到一只猫')
  q.add({ message, chatId: 'private:1#qq/adapter-onebot', proactive: 'purpose' })
  const flushed = []
  await q.flush(
    async () => ({ message_id: 7 }),
    () => true,
    (item) => flushed.push(item),
  )
  assert.equal(flushed[0].proactive, 'purpose')
  assert.deepEqual(flushed[0].message, message)
  q.add({ message, chatId: 'private:1#qq/adapter-onebot' })
  await q.flush(
    async () => ({ message_id: 8 }),
    () => true,
    (item) => flushed.push(item),
  )
  assert.equal('proactive' in flushed[1], false)
})

test('收到补充后仅丢弃本会话该发言人的待补发回复', async () => {
  const q = make()
  const add = (chatId, note, sender) =>
    q.add({
      message: text(note),
      chatId,
      note,
      incomingReply: Boolean(sender),
      replySenders: sender ? [sender] : undefined,
    })
  add('group:a', '先处理的消息')
  add('group:a', '旧回复', '甲')
  add('group:a', '给乙的回复', '乙')
  add('group:b', '另一群的回复', '甲')
  const sent = []
  await q.flush(async (item) => {
    sent.push(item.note)
    if (sent.length === 1) q.discardReplies('group:a', '甲')
    return { message_id: sent.length }
  })
  assert.deepEqual(sent, ['先处理的消息', '给乙的回复', '另一群的回复'])
})

test('换号和重启后只由原账号补发，旧队列缺少账号时不投递', async t => {
  const file = join(process.env.AURABOT_DATA_DIR, 'retry.json')
  const chatId = 'private:10001#qq/adapter-onebot'
  const sent = []
  const login = id => qqBot({ bot: { sendPrivateMessage: async () => {
    sent.push(id)
    return { message_id: '1' }
  } } }, id)
  const fake = createFakeDsh({})
  const cfg = normalize({ enabled: true, setupDone: true })
  let bot = qqBot({ bot: { sendPrivateMessage: async () => {
    bot = login('222')
    throw new OneBotError('send_private_msg', { message: 'offline' }, { transport: true })
  } } }, '111')
  const open = () => createHub({ bot: () => bot, dsh: fake.ctx, getConfig: () => cfg,
    log, outbox: createOutbox({ file, log }) })
  const first = open()
  try {
    assert.ok((await first.sendSegments(chatId, text('原账号'))).queued)
  } finally { first.dispose() }
  const box = createOutbox({ file, log })
  assert.equal(box.list()[0].selfId, '111')
  box.add({ chatId, message: text('旧数据') })
  const second = open()
  t.after(() => { second.dispose(); fake.dispose() })
  assert.deepEqual(await second.flushOutbox(), { sent: 0, dropped: 1, left: 1 })
  assert.deepEqual(sent, [])
  bot = login('111')
  assert.equal((await second.flushOutbox()).sent, 1)
  assert.deepEqual(sent, ['111'])
})

test('退避只阻塞同一账号同一会话，重复刷新不重复发送', async () => {
  let now = 0
  const box = make({ now: () => now })
  const add = (note, chatId = 'group:a', selfId = '1') =>
    box.add({ note, message: text(note), chatId, selfId })
  add('A')
  add('B')
  add('另一个群', 'group:b')
  add('另一个账号', 'group:a', '2')
  const sent = []
  const send = async item => {
    if (item.note === 'A' && now < 50000) throw Object.assign(Error('offline'), { transport: true })
    sent.push(item.note)
  }
  for (now = 10000; now <= 50000; now += 10000) await box.flush(send)
  assert.deepEqual(sent, ['另一个群', '另一个账号'])
  await Promise.all([box.flush(send), box.flush(send)])
  assert.deepEqual(sent, ['另一个群', '另一个账号', 'A', 'B'])
})
