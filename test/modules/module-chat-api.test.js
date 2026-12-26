import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import { createHub } from '../helpers/hub.js'
import { confirmedChatDelivery } from '../../src/chat/receipts.ts'
import { createRecognizer } from '../../packages/modules/asr/recognize.ts'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { hostCtx } from '../helpers/chat-facade.js'

const OWNER = '10001',
  CHAT = `private:${OWNER}#qq/adapter-onebot`,
  GROUP = 'group:555#qq/adapter-onebot'
const ownerChat = { chatId: CHAT, kind: 'private', userId: OWNER, groupId: '', nickname: '主人' }
const groupChat = { chatId: GROUP, kind: 'group', userId: OWNER, groupId: '555', nickname: '主人' }
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
async function setup(t, options = {}) {
  const database = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-module-chat-'))
  const before = { data: process.env.AURABOT_DATA_DIR, workspace: process.env.AURABOT_WORKSPACE }
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'workspace')
  const cfg = normalize({
    enabled: true,
    setupDone: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    inboundAccess: {
      limitGroups: true,
      groups: [{ platform: 'qq', botId: 'adapter-onebot', id: '555' }],
    },
    voice: { enabled: false },
    stickers: { enabled: false },
    conversationContext: { enabled: true },
    model: { vision: 'on' },
    merge: { enabled: false },
  })
  const fake = createFakeDsh({ brain: async () => '' }),
    rows = [],
    calls = [],
    memory = [],
    activity = [],
    deliveries = []
  let muted = false
  cfg.voice.asrApi.provider = ''
  const recognizer = createRecognizer(
    { harness: fake.ctx, root: { config: cfg }, ...hostCtx(), config: {}, logger: { debug() {} } },
    join(dir, 'media'),
  )
  const hub = createHub({
    services: (name) => (name === 'database' ? database : undefined),
    dsh: fake.ctx,
    getConfig: () => cfg,
    selfId: '20002',
    asr: () => recognizer,
    log: { info() {}, warn() {}, debug() {}, error() {} },
    onebot: {
      connected: true,
      async call(action, params) {
        calls.push({ action, params })
        return options.onebotCall
          ? options.onebotCall(action, params)
          : { message_id: calls.length }
      },
    },
    contextProviders: options.contextProviders,
    onActivity: (a) => activity.push(a),
    isMuted: () => muted,
    hooks: {
      journal: (row) => rows.push(row),
      deliveryScope: (chatId, personaId, selfId) => ({ chatId, personaId, selfId }),
      delivery: (chatId, messageId, scope) => {
        const receipt = confirmedChatDelivery(chatId, messageId, scope.selfId)
        if (receipt) deliveries.push(receipt)
      },
      ...options.hooks,
    },
  })
  const off = fake.ctx.on('session/event', hub.onSessionEvent)
  t.after(() => {
    hub.dispose()
    off()
    fake.dispose()
    for (const [key, value] of [
      ['AURABOT_DATA_DIR', before.data],
      ['AURABOT_WORKSPACE', before.workspace],
    ]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    cleanupDir(dir)
  })
  return {
    hub,
    cfg,
    fake,
    rows,
    calls,
    memory,
    activity,
    deliveries,
    mute: (value) => {
      muted = value
    },
  }
}

test('插件在同一会话的下一轮可以提供新分享，同时隔离其他会话', async (t) => {
  const entries = new Map()
  const contexts = []
  const s = await setup(t, {
    contextProviders: [
      (where) => {
        const { selfId, target, level } = where
        contexts.push({ selfId, target, level })
        return (
          target &&
          entries.get(
            JSON.stringify([selfId, target.platform, target.botId, target.type, target.id]),
          )
        )
      },
    ],
  })
  const ask = (chat) => s.hub.pushToSession(chat, [{ type: 'text', text: '视频来自哪里？' }], OWNER)
  await ask(ownerChat)
  const first = s.fake.turns.at(-1)
  assert.doesNotMatch(first.ctxText, /BV1Example01/)
  entries.set(
    JSON.stringify(['20002', 'qq', 'adapter-onebot', 'private', OWNER]),
    '已分享 BV1Example01，原始链接和发送时间在分享记录内',
  )
  await ask(groupChat)
  assert.doesNotMatch(s.fake.turns.at(-1).ctxText, /BV1Example01/)
  await ask(ownerChat)
  const followup = s.fake.turns.at(-1)
  assert.equal(followup.sessionId, first.sessionId)
  assert.match(followup.ctxText, /已分享 BV1Example01/)
  assert.equal(contexts.at(-1).selfId, '20002')
  assert.deepEqual(contexts.at(-1).target, {
    platform: 'qq',
    botId: 'adapter-onebot',
    type: 'private',
    id: OWNER,
  })
  assert.ok(contexts.at(-1).level)
})

test('流水通知与落盘同源：来源端标记不落盘，监听失败不影响写入，调试不通知', async (t) => {
  const s = await setup(t)
  assert.equal(
    await s.hub.logChat(CHAT, '主人', 'a'.repeat(600), OWNER, {
      via: 'external',
      originId: 'client-1',
      interaction: [OWNER, OWNER],
    }),
    true,
  )
  assert.equal(s.rows.length, 1)
  assert.equal(s.rows[0].text.length, 500)
  assert.equal(s.rows[0].originId, 'client-1')
  assert.deepEqual(s.rows[0].interaction, [OWNER])
  const [day] = s.hub.chatLogDays(),
    [row] = s.hub.chatLogOf(day)
  assert.deepEqual(
    row,
    Object.fromEntries(Object.entries(s.rows[0]).filter(([k]) => k !== 'originId')),
  )
  assert.equal('originId' in row, false)

  const delivered = await s.hub.deliver(CHAT, '<message>实际发出的消息</message>')
  assert.equal(delivered.sent, '实际发出的消息')
  assert.deepEqual(s.calls, [
    {
      action: 'send_private_msg',
      params: { user_id: OWNER, message: [{ type: 'text', data: { text: '实际发出的消息' } }] },
    },
  ])
  const replies = s.rows.filter((r) => r.who === 'bot')
  assert.equal(replies.length, 1)
  assert.equal(replies[0].text, '实际发出的消息')
  assert.deepEqual(
    s.hub
      .chatLogDays()
      .flatMap((d) => s.hub.chatLogOf(d))
      .filter((r) => r.who === 'bot'),
    replies,
  )
  const count = s.rows.length
  s.cfg.debug = true
  await s.hub.logChat(CHAT, '主人', '调试内容', OWNER)
  assert.equal(s.rows.length, count)
  assert.ok(!s.hub.chatLogOf(day).some((r) => r.text === '调试内容'))
  const other = await setup(t, {
    hooks: {
      journal() {
        throw new Error('consumer failed')
      },
    },
  })
  assert.equal(await other.hub.logChat(CHAT, 'bot', '落盘不回滚'), true)
  assert.equal(other.hub.chatLogOf(other.hub.chatLogDays()[0])[0].text, '落盘不回滚')
})

test('外部主人输入复用已有会话、原话档案、即时记忆和来源，群会话使用群主人预设', async (t) => {
  const s = await setup(t)
  await s.hub.pushToSession(ownerChat, [{ type: 'text', text: '准备' }], OWNER)
  const sid = s.hub.sessions()[CHAT].sessionId
  let checks = 0
  assert.deepEqual(
    await s.hub.receiveOwnerMessage(CHAT, {
      text: '记住：喜欢蓝色',
      via: 'companion',
      originId: 'source-1',
      assertAuthorized: () => {
        checks++
      },
    }),
    { ok: true },
  )
  const turn = s.fake.turns.at(-1)
  assert.equal(turn.sessionId, sid)
  assert.equal(turn.source.speaker.role, 'owner')
  assert.ok(checks >= 3)
  assert.ok((await s.hub.recentMessagesOf(CHAT)).some((r) => r.text.includes('喜欢蓝色')))
  const row = s.rows.find((r) => r.text === '记住：喜欢蓝色')
  assert.equal(row.via, 'companion')
  assert.equal(row.originId, 'source-1')
  assert.equal(row.uid, OWNER)
  assert.ok(s.activity.some((a) => a.kind === 'in' && a.owner && a.text.includes('喜欢蓝色')))
  await s.hub.pushToSession(groupChat, [{ type: 'text', text: '群准备' }], OWNER)
  const groupSid = s.hub.sessions()[GROUP].sessionId
  await s.hub.receiveOwnerMessage(GROUP, { text: '来自外部的群消息', via: 'companion' })
  assert.equal(s.fake.turns.at(-1).sessionId, groupSid)
  assert.equal(s.fake.turns.at(-1).preset, 'aurabot-group-owner')
  assert.equal(s.fake.turns.at(-1).source.speaker.chat, 'group')
  assert.equal(s.fake.turns.at(-1).source.speaker.role, 'owner')
  assert.equal(Object.keys(s.hub.sessions()).length, 2)
  await assert.rejects(
    s.hub.receiveOwnerMessage('private:999#qq/adapter-onebot', { text: '不创建会话' }),
    { status: 404 },
  )
  await assert.rejects(s.hub.receiveOwnerMessage('system:other', { text: '不创建系统会话' }), {
    status: 404,
  })
  s.cfg.inboundAccess.groups = []
  await assert.rejects(s.hub.receiveOwnerMessage(GROUP, { text: '不绕白名单' }), { status: 403 })
  s.mute(true)
  await assert.rejects(s.hub.receiveOwnerMessage(CHAT, { text: '不绕暂停' }), { status: 403 })
  s.mute(false)
  s.cfg.enabled = false
  await assert.rejects(s.hub.receiveOwnerMessage(CHAT, { text: '不绕总开关' }), { status: 503 })
})

test('已确认的 OneBot 送达使用稳定来源 ID，模拟或失败不会产生回执', async (t) => {
  let failed = false,
    current = true
  const s = await setup(t, {
    onebotCall: async () => {
      if (failed) throw new Error('fixture transport failed')
      return { message_id: -123 }
    },
  })
  const message = [{ type: 'text', attrs: { content: '送达测试' } }]
  await s.hub.sendSegments(CHAT, message, '测试')
  await s.hub.sendSegments(CHAT, message, '测试')
  assert.equal(s.deliveries.length, 2)
  const first = s.deliveries[0]
  assert.equal(first.status, 'confirmed')
  assert.equal(first.messageId, '-123')
  assert.equal(first.chatId, CHAT)
  assert.equal(first.platform, 'qq')
  assert.equal(s.deliveries[1].originId, first.originId)
  assert.ok(Object.isFrozen(first))
  assert.equal('text' in first, false)
  const captured = await s.hub.capture(() => s.hub.sendSegments(CHAT, message, '模拟'), {
    simulate: true,
  })
  assert.equal(captured.sent.closed, true, '模拟结束后捕获上下文必须作废')
  assert.equal(s.deliveries.length, 2)
  s.cfg.debug = true
  await s.hub.sendSegments(CHAT, message, '调试投递')
  assert.equal(s.deliveries.length, 3, '调试日志不影响真实投递')
  assert.equal(s.deliveries[2].status, 'confirmed')
  s.cfg.debug = false
  await s.hub.sendSegments(CHAT, message, '敏感', { sensitive: true })
  failed = true
  await s.hub.sendSegments(CHAT, message, '失败', { quiet: true })
  failed = false
  await s.hub.sendSegments(CHAT, message, '迟到', {
    isCurrent: () => {
      const before = current
      current = false
      return before
    },
  })
  assert.equal(s.deliveries.length, 3)
})

test('QQ 入站流水通知提供来源 ID，原生日志保留原字段', async (t) => {
  const s = await setup(t)
  await s.hub.onMessage({
    post_type: 'message',
    message_type: 'private',
    sub_type: 'friend',
    self_id: 20002,
    user_id: Number(OWNER),
    message_id: 9988,
    sender: { user_id: Number(OWNER), nickname: '主人' },
    message: [{ type: 'text', data: { text: '入站来源测试' } }],
  })
  const row = s.rows.find((entry) => entry.text === '入站来源测试')
  assert.equal(row.originId, JSON.stringify(['in', CHAT, '20002', '9988']))
  const logged = s.hub.chatLogOf(s.hub.chatLogDays()[0]).find((entry) => entry.text === row.text)
  assert.equal('originId' in logged, false)
})

test('外部 WAV 直接走既有 DSH 识别，不调用 QQ 音频接口；撤销期间不写迟到流水或提交模型', async (t) => {
  const s = await setup(t)
  await s.hub.pushToSession(ownerChat, [{ type: 'text', text: '准备' }], OWNER)
  const wav = buildWav(new Int16Array(160), 16000)
  let seen = false
  s.fake.ctx.services.speechToText = {
    resolve: ({ audio }) => {
      seen = Buffer.from(audio).equals(wav)
      return {}
    },
    transcribe: async () => '外部语音内容',
  }
  await s.hub.receiveOwnerMessage(CHAT, { wav })
  assert.equal(seen, true)
  assert.ok(s.fake.turns.at(-1).userText.includes('外部语音内容'))
  assert.ok(!s.calls.some((c) => ['get_record', 'fetch_ptt_text'].includes(c.action)))
  const gate = deferred(),
    entered = deferred()
  s.fake.ctx.services.speechToText.transcribe = () => {
    entered.resolve()
    return gate.promise
  }
  let authorized = true
  const pending = s.hub.receiveOwnerMessage(CHAT, {
    wav,
    assertAuthorized: () => {
      if (!authorized) throw Object.assign(new Error('revoked'), { status: 401 })
    },
  })
  await entered.promise
  authorized = false
  gate.resolve('迟到输入')
  await assert.rejects(pending, { status: 401 })
  assert.ok(!s.rows.some((r) => r.text.includes('迟到输入')))
  assert.ok(!s.fake.turns.some((r) => r.userText.includes('迟到输入')))
})

test('异步 prompt 准备期间撤销身份，投递前再次鉴权；旧主人在途输入不能交给新主人会话', async (t) => {
  let block = false
  const entered = deferred(),
    gate = deferred()
  const s = await setup(t, {
    hooks: {
      prompt: async (content) => {
        if (block) {
          entered.resolve()
          await gate.promise
        }
        return content
      },
    },
  })
  await s.hub.pushToSession(ownerChat, [{ type: 'text', text: '准备' }], OWNER)
  block = true
  const pending = s.hub.receiveOwnerMessage(CHAT, { text: '异步输入' })
  await entered.promise
  s.cfg.owners = [{ platform: 'qq', userId: '10009' }]
  gate.resolve()
  await assert.rejects(pending, { status: 503 })
  assert.ok(!s.fake.turns.some((r) => r.userText.includes('异步输入')))
})
