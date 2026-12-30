import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../../helpers/fake-dsh.js'
import { createHub } from '../../helpers/hub.js'
import { normalize } from '../../../src/core/config/index.ts'
import { cleanupDir } from '../../helpers/cleanup.js'

const OWNER = '10000001'
const CHAT = `private:${OWNER}#qq/adapter-onebot`
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise(setImmediate)
}

function setup(t, { brain, review } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-nudge-session-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'workspace')
  const sent = []
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    workspaceDir: dir,
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const fake = createFakeDsh({ brain })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call() {
        return { message_id: 1 }
      },
    },

    buildTools: () => [{ name: 'aura-tool-local_probe', execute: async () => ({ ok: true }) }],
    hooks: {
      send: async (segments) => {
        sent.push(segments)
        return segments
      },
    },
  })

  fake.ctx.on('session/event', (session, event) => hub.onSessionEvent(session, event))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old

    try {
      cleanupDir(dir)
    } catch {}
  })
  return { hub, fake, sent, cfg }
}

test('runTurnInChat：独立后台生成，投递到原私聊', async (t) => {
  const s = setup(t, {
    brain: async ({ text }) =>
      String(text).includes('追一句') ? '<message>在呢在呢</message>' : '',
  })
  const r = await s.hub.runTurnInChat(
    CHAT,
    '【系统提醒】她刚才问你几点下班，20 分钟没回了，轻轻追一句。',
    { noTools: true, userText: '【系统提醒，不是主人说的话】（她主动找你）' },
  )
  assert.equal(r.ok, true, '这一轮正常结束')
  assert.match(r.sent, /在呢在呢/, '真发出去的正文要如实报给调用方')
  const turn = s.fake.turns.at(-1)
  assert.match(turn.userText, /追一句/, '提示词进入后台会话')

  assert.ok(s.sent.length >= 1, '回复由 turn/end 正常落地')
  assert.match(JSON.stringify(s.sent), /在呢在呢/)
})

test('runTurnInChat：noTools 草稿会话独立禁用预设工具', async (t) => {
  const s = setup(t, { brain: async () => '在呢' })
  await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(s.fake.agents.size, 0)
  assert.equal(s.fake.turns[0].request.tools, undefined)
})

test('runTurnInChat：主人正在说话（busy）时让位，并且绝不收工具', { timeout: 10000 }, async (t) => {
  const started = Promise.withResolvers()
  const { promise: gate, resolve: release } = Promise.withResolvers()
  t.after(() => release())
  const s = setup(t, {
    brain: async () => {
      started.resolve()
      await gate
      return '她的回答'
    },
  })

  const busyPromise = s.hub.pushToSession(
    { kind: 'private', chatId: CHAT, userId: OWNER, groupId: '', nickname: '主人' },
    [{ type: 'text', text: '在吗' }],
    OWNER,
    { queryText: '在吗' },
  )

  await started.promise
  assert.equal(s.hub.busy(), true, '主人那一轮应当已经被占住')
  const agent = [...s.fake.agents.values()].pop()
  const lockedBefore = agent.guestLocked
  const r = await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'busy', '主人那一轮还没结束，追问必须让位')
  assert.equal(agent.guestLocked, lockedBefore, '让位时不能动主人的工具（这是不能带进线上的事故）')
  release()
  await busyPromise
  await settle()
})

test('runTurnInChat：不支持的目标（群聊/非法 chatId）直接拒绝', async (t) => {
  const s = setup(t, { brain: async () => 'x' })
  assert.equal(
    (await s.hub.runTurnInChat('group:123#qq/adapter-onebot', 'x')).reason,
    'unsupported-chat',
  )
  assert.equal((await s.hub.runTurnInChat('nonsense', 'x')).reason, 'unsupported-chat')
  assert.equal((await s.hub.runTurnInChat('', 'x')).reason, 'unsupported-chat')
})

test('runTurnInChat：她选择沉默时 ok:true 但 sent 为空', async (t) => {
  const s = setup(t, { brain: async () => '[沉默]' })
  const r = await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(r.ok, true, '这一轮是正常结束的')
  assert.equal(r.sent, '', '没发出去就不能算发过')
})

test('runTurnInChat：suppressDelivery 时不往 QQ 发，把原文交回调用方（内部备忘不外泄）', async (t) => {
  const memo = '今天的大米布丁我做好了，你要不要尝尝？\n\n【目的】说说布丁\n【状态】完成'
  const s = setup(t, { brain: async () => memo })
  const r = await s.hub.runTurnInChat(CHAT, '【主动找主人】做布丁去了', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r.ok, true)
  assert.match(r.raw, /大米布丁/, '原文要原样交回调用方（含内部备忘）')
  assert.match(r.raw, /【目的】/, 'suppress 模式必须把备忘一起还回来，让调用方自己清洗')
  assert.equal(s.sent.length, 0, 'suppressDelivery 时一条都不许往 QQ 发（否则备忘直接泄到聊天里）')

  assert.equal(s.hub.busy(), false, 'suppress 之后轮次必须放开')
})

test('suppressDelivery 的那一轮不能被当成「她在私聊里说过话」（不落 saidElsewhere）', async (t) => {
  const s = setup(t, { brain: async () => '正文\n\n【目的】x\n【状态】完成' })
  await s.hub.runTurnInChat(CHAT, '【主动找主人】x', { noTools: true, suppressDelivery: true })
  assert.deepEqual(s.hub.saidElsewhereOf(CHAT), [], '还没真发出去的话不能算说过')
})

test('runTurnInChat：suppressDelivery 状态用完即清，不残留给下一轮', { timeout: 10000 }, async (t) => {
  const s = setup(t, {
    brain: async ({ text }) =>
      String(text).includes('主动找主人')
        ? '她主动说的话\n\n【目的】x'
        : '<message>主人的正常回复</message>',
  })
  const r1 = await s.hub.runTurnInChat(CHAT, '【主动找主人】一', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r1.ok, true)
  const r2 = await s.hub.runTurnInChat(CHAT, '【主动找主人】二', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r2.ok, true)
  assert.equal(s.sent.length, 0, '两轮 suppress 都不许往 QQ 发')
  const initial = [...s.fake.agents.keys()]
  assert.equal(initial.length, 0)

  const chat = { kind: 'private', chatId: CHAT, userId: OWNER, groupId: '', nickname: '主人' }
  const ended = Promise.withResolvers()
  await s.hub.pushToSession(chat, [{ type: 'text', text: '你在干嘛' }], OWNER, {
    queryText: '你在干嘛',
    onTurnEnd: ended.resolve,
  })
  const receipt = await ended.promise
  assert.equal(receipt.ok, true, receipt.error)
  assert.ok(
    s.sent.length >= 1,
    '主人的正常消息必须照旧投递（suppressDelivery 不能泄漏到别人的轮次）',
  )
  assert.match(JSON.stringify(s.sent), /主人的正常回复/)
  assert.equal(s.fake.agents.size, 1, '只有普通私聊创建会话')
  await s.hub.runTurnInChat(CHAT, '主动找主人', { noTools: true, suppressDelivery: true })
  assert.equal(s.fake.agents.size, 1, '重复主动生成不新增会话')
  const foreground = [...s.fake.agents.keys()][0]
  assert.equal(s.fake.agents.get(foreground).guestLocked, 1, '主会话仅保留自身的委派限制')
})

test('独立生成时不锁前台工具，迟到的模型回复不能投递', { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers()
  const model = Promise.withResolvers()
  const { hub, fake, sent } = setup(t, {
    brain: async () => {
      started.resolve()
      return model.promise
    },
  })
  t.after(() => model.resolve('[沉默]'))
  const turn = hub.runTurnInChat(CHAT, '等一下', { noTools: true })
  await started.promise
  assert.equal(fake.agents.size, 0)
  hub.dispose()
  assert.deepEqual(await turn, { ok: false, reason: 'disposed' })
  assert.equal(fake.agents.size, 0)
  model.resolve('迟到的回复')
  await settle()
  assert.equal(sent.length, 0)
})

test('前台 → 主动草稿 → 前台保留同一会话和工具列表', async (t) => {
  const offered = []
  const { hub, fake } = setup(t, {
    brain: async ({ offeredTools }) => {
      offered.push(await offeredTools())
      return '<message>在呢</message>'
    },
  })
  for (const noTools of [false, true, false]) {
    const r = await hub.runTurnInChat(CHAT, noTools ? '后台草稿' : '正常聊天', {
      noTools,
      suppressDelivery: true,
    })
    assert.ok(r.ok, r.error || r.reason)
    await settle()
  }
  const [before, draft, after] = fake.turns
  assert.notEqual(draft.sessionId, before.sessionId)
  assert.equal(after.sessionId, before.sessionId)
  assert.ok(offered[0].includes('aura-tool-local_probe'))
  assert.ok(!offered[0].includes('aura-tool-task'))
  assert.deepEqual(offered[1], [])
  assert.deepEqual(offered[2], offered[0])
})
