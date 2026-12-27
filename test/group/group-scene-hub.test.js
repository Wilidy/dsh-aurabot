import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { requestTurn } from '../../src/core/pipeline/turn-request.ts'
import { createHub, qqBot, sessionOf } from '../helpers/hub.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { createTurnQueue } from '../../packages/modules/chat/turn/queue.ts'
import { normalize } from '../../src/core/config/index.ts'

const BOT = '20000002',
  GROUP = '30000003',
  USER = '10000002'
const at = (qq) => ({ type: 'at', data: { qq } })
const words = (text) => ({ type: 'text', data: { text } })
const picture = { type: 'image', data: { file: 'missing-picture' } }

test('群聊入口到平台回执：说出口的索图创造预期，独立话题不延时，合批只生成一次', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-scene-hub-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const now = new Date(2026, 11, 12, 20).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const cfg = normalize({
    enabled: true,
    setupDone: true,
    workspaceDir: dir,
    inboundAccess: { groups: [{ platform: 'qq', botId: 'adapter-onebot', id: GROUP }] },
    group: { proactiveEnabled: false, engagedEnabled: true, quietHours: [0, 0] },
    stickers: { autoChance: 0 },
    voice: { enabled: false },
  })
  const snapshots = [],
    sent = [],
    logs = []
  const fake = createFakeDsh({
    brain: async () =>
      snapshots.length === 1
        ? `⟦REPLY⟧<message>发我看看</message><affinity userId="${USER}" delta="+3"/><await-reply user="${USER}" kind="image"/><mood delta="+4" mood="happy"/>⟦/REPLY⟧`
        : '⟦REPLY⟧<message>接到了</message><end-dialogue/><mood delta="+1"/>⟦/REPLY⟧',
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: Object.fromEntries(
      ['info', 'warn', 'error', 'debug'].map((k) => [k, (...args) => logs.push(args.join(' '))]),
    ),
    hooks: {
      prompt: (content, info) => {
        snapshots.push({ content, ids: info.turnToken?.sourceIds })
        return content
      },
    },
    onebot: {
      async call(action, params) {
        if (action === 'send_group_msg') sent.push(params.message)
        return { message_id: sent.length + 100, group_name: '回放群' }
      },
    },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(async () => {
    hub.dispose()
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    await cleanupDir(dir)
  })
  const say = (id, uid, message) =>
    hub.onMessage({
      post_type: 'message',
      message_type: 'group',
      self_id: Number(BOT),
      group_id: Number(GROUP),
      user_id: Number(uid),
      message_id: id,
      sender: { user_id: Number(uid), nickname: uid },
      message,
    })
  const tick = async (ms) => {
    t.mock.timers.tick(ms)
    for (let i = 0; i < 80; i++) await new Promise(setImmediate)
  }
  await say(1, USER, [at(BOT), words('我看怎么还有加多宝')])
  await tick(5000)
  assert.equal(sent.length, 1, logs.join('\n'))
  assert.doesNotMatch(JSON.stringify(sent), /await-reply|<mood|<affinity/)
  await tick(125000)
  await say(2, '10000003', [picture])
  await say(3, USER, [picture])
  await tick(4000)
  await say(4, USER, [words('明明还有联动')])
  await tick(2000)
  await say(5, '10000003', [at('10000004'), words('你下班了吗')])
  await tick(1600)
  assert.equal(sent.length, 2, logs.join('\n'))
  assert.deepEqual(snapshots[1].ids, ['3', '4'])
  assert.equal(fake.turns.length, 2)
  assert.doesNotMatch(JSON.stringify(sent), /end-dialogue/)
  await say(6, USER, [words('再说一句')])
  await tick(15000)
  assert.equal(fake.turns.length, 2)
  await tick(125000)
  const bot = qqBot({}, BOT)
  const question = sessionOf(bot, {
    post_type: 'message',
    message_type: 'group',
    self_id: Number(BOT),
    group_id: Number(GROUP),
    user_id: Number(USER),
    message_id: 7,
    sender: { user_id: Number(USER), nickname: USER },
    message: [words('谁 @ 我了？')],
  })
  assert.equal(requestTurn(question), true)
  await hub.onMessage(question)
  await tick(8000)
  assert.equal(fake.turns.length, 3, logs.join('\n'))
  assert.deepEqual(snapshots[2].ids, ['7'])
  assert.equal(sent.length, 3)
})

test('并行话题在提交前复核小时预算，拒绝一段后仍会处理排在后面的管理员呼叫', async (t) => {
  const start = new Date(2026, 11, 12, 20).getTime()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const cfg = normalize({ group: { mustMaxPerHour: 1 } })
  const chat = { chatId: 'room', kind: 'group', groupId: GROUP }
  const sent = []
  const charged = new Map()
  const guard = {
    groupChatAllowed: () => true,
    isBusy: (id) => guard.busy.has(id),
    clearRunning() {},
    turnSignature: () => '',
    pending: new Map(),
    busy: new Map(),
    busyTurns: new Map(),
    busySessions: new Map(),
    running: new Map(),
    RANK: { must: 3 },
  }
  const queue = createTurnQueue({
    getConfig: () => cfg,
    isDisposed: () => false,
    turnGuard: guard,
    groups: { groupEngagedRun: new Map(), groupRefs: new Map(), groupMusts: charged },
    groupPrompt: async () => ({ text: '', speakers: [], archiveMessages: [] }),
    lastSpeaker: new Map(),
    stats: { bump() {} },
    log: { info() {}, error: assert.fail },
    pushToSession: async (_, __, uid, { turnToken }) => {
      sent.push(uid)
      queue.release(chat.chatId, turnToken)
    },
  })
  for (const [index, uid] of ['甲', '乙', '管理员'].entries()) {
    queue.enqueue(chat, [], uid, false, 'must', {
      messageId: String(index + 1),
      groupEntry: {
        mid: String(index + 1),
        t: start,
        uid,
        authority: index === 2 ? 4 : 1,
        sceneScope: 'group',
        scene: { sceneId: uid, waitMs: 5000 + index * 500 },
      },
    })
  }
  for (const ms of [5000, 500, 500]) {
    t.mock.timers.tick(ms)
    await new Promise(setImmediate)
  }
  assert.deepEqual(sent, ['甲', '管理员'])
  assert.equal(charged.get('room').length, 1)
  assert.equal(guard.pending.size, 0)
})
