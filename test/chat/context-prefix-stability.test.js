import { promptBlock } from '../../src/core/module/kernel/prompts.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { normalize } from '../../src/core/config/index.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import {
  currentTimeStamp,
  TIME_CONTEXT_GUIDE,
} from '../../src/chat/reply/context/time-context.ts'

const root = mkdtempSync(join(tmpdir(), 'aurabot-context-prefix-'))
process.env.AURABOT_WORKSPACE = join(root, 'workspace')
const { createHub } = await import('../helpers/hub.js')
const OWNER = '10000001',
  MEMBER = '10000009',
  BOT = '20000002',
  GROUP = '30000003'

const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise(setImmediate)
}

let seq = 300
const event = (kind, userId, text) => ({
  post_type: 'message',
  message_type: kind,
  sub_type: kind === 'group' ? 'normal' : 'friend',
  self_id: Number(BOT),
  user_id: Number(userId),
  message_id: ++seq,
  ...(kind === 'group' ? { group_id: Number(GROUP) } : {}),
  sender: { user_id: Number(userId), nickname: 'u' + userId },
  message: [
    { type: 'text', data: { text } },
    ...(kind === 'group' ? [{ type: 'at', data: { qq: BOT } }] : []),
  ],
})

function snapshotLog() {
  let last
  const sent = []
  return {
    sent,
    step(text) {
      if (text === last) return
      last = text
      sent.push(text)
    },
  }
}

function setup(t, now, blocks = []) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'data-'))
  const reminders = new Map()
  let candidate = 0
  const hooks = {
    prompt: async (content, info) => {
      const list = reminders.get(info.chat.chatId) || []
      list.push(`当前账号的表情候选：${JSON.stringify([{ id: 'sticker-' + ++candidate }])}`)
      reminders.set(info.chat.chatId, list)
      return content
    },
    clearTurnReminders: (chatId) => reminders.delete(chatId),
    takeTurnReminders: (chatId) => {
      const list = reminders.get(chatId) || []
      reminders.delete(chatId)
      return list
    },
  }
  const contextProviders = [
    ({ chat }) => ['（你对对方的印象：喜欢猫）', ...(reminders.get(chat?.chatId) || [])].join('\n\n'),
  ]
  const cfg = normalize({
    enabled: true,
    setupDone: true,
    owners: [{ platform: 'qq', userId: OWNER }],
    inboundAccess: {
      groups: [{ platform: 'qq', id: GROUP }],
      privateUsers: [{ platform: 'qq', id: OWNER }],
    },
    group: { interjectChance: 0, quietHours: [0, 0] },
    voice: { enabled: false },
    stickers: { enabled: false, collect: false, reactChance: 0 },
  })
  const log = snapshotLog()
  const contextNow = () =>
    [...[...fake.agents.values()].at(-1).sections.values(), ...[...fake.agents.values()].at(-1).contexts.values()]
      .map((c) => c.text())
      .filter(Boolean)
      .join('\n')
  const fake = createFakeDsh({
    brain: async ({ ctxText }) => {
      log.step(ctxText)
      for (let i = 0; i < 2; i++) {
        t.mock.timers.tick(61_000)
        log.step(contextNow())
      }
      return '<message>好</message>'
    },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    hooks,
    contextProviders,
    promptBlocks: (kind) => blocks.filter((block) => block.kind === kind),
    services: (name) =>
      name === 'session-authority'
        ? { read: (_, e) => (String(e.userId) === OWNER ? 5 : 1) }
        : null,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: {
      connected: true,
      async call() {
        return { message_id: 1, nickname: '主人', group_name: '测试群' }
      },
    },
  })
  const off = fake.ctx.on('session/event', hub.onSessionEvent)
  t.after(() => {
    hub.dispose()
    off()
    fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const send = async (kind, userId, text) => {
    const before = fake.turns.length
    await hub.onMessage(event(kind, userId, text))
    for (let i = 0; i < 100 && fake.turns.length === before; i++) {
      t.mock.timers.tick(1000)
      await settle()
    }
    await settle()
    assert.equal(fake.turns.length, before + 1, '等到这一轮')
    return fake.turns.at(-1)
  }
  return { fake, log, send }
}

test('私聊连续多轮、轮内跨分钟：运行时上下文只发一次，时间和轮次提醒随消息走', async (t) => {
  const s = setup(t, new Date(2026, 11, 15, 23, 58).getTime())
  const turns = []
  for (let i = 0; i < 4; i++) {
    const at = new Date(Date.now())
    const turn = await s.send('private', OWNER, '第' + i + '句')
    turns.push({ turn, at })
    t.mock.timers.tick(7 * 60_000)
  }
  assert.equal(s.log.sent.length, 1, '整份上下文只在第一次进历史')
  const context = s.log.sent[0]
  assert.ok(context.includes(TIME_CONTEXT_GUIDE))
  assert.ok(context.includes('（你对对方的印象：喜欢猫）'))
  assert.doesNotMatch(context, /【当前本机时间】20\d\d-/)
  assert.doesNotMatch(context, /本轮来源|表情候选|uploads 是附件/)
  for (const [i, { turn, at }] of turns.entries()) {
    assert.ok(turn.userText.startsWith('【本轮附注'), '附注在消息最前面')
    assert.ok(turn.userText.includes(currentTimeStamp(at)), `第 ${i} 轮带上当时的时间`)
    assert.match(turn.userText, /本轮来源：管理者/)
    assert.match(turn.userText, /uploads 是附件/)
    assert.ok(turn.userText.includes(`sticker-${i + 1}"`), '本轮的表情候选写进本轮消息')
    assert.equal(turn.userText.split('表情候选').length, 2, '上一轮的提醒不会再带一次')
    assert.equal(turn.inputText.includes('第' + i + '句'), true, '原消息仍是最后一段')
  }
})

test('群聊换人说话：本轮来源随消息变，上下文仍保持同一份', async (t) => {
  const s = setup(t, new Date(2026, 11, 15, 10, 0).getTime())
  const first = await s.send('group', OWNER, '大家好')
  t.mock.timers.tick(3 * 60_000)
  const second = await s.send('group', MEMBER, '你好呀')
  assert.equal(s.log.sent.length, 1)
  assert.match(first.userText, /本轮来源：管理者/)
  assert.doesNotMatch(first.userText, /一级用户要求画图/)
  assert.doesNotMatch(second.userText, /本轮来源：管理者/)
  assert.match(
    second.userText,
    /权限未开放：绘图（1 级权限矩阵）、视频生成（1 级权限矩阵）、翻唱（1 级权限矩阵）/,
  )
  assert.match(second.userText, /【当前本机时间】2026-12-15 星期二 上午 10:0\d/)
  assert.doesNotMatch(s.log.sent[0], /本轮来源|画图需要二级权限|权限未开放/)
})

test('轮次提醒：提交时整批带走，之后轮内新登记的留在单轮队列；模块上下文按 key 排序', () => {
  const rec = (key) => ({ key, moduleId: key, instance: key, contexts: [], rules: [], dshTools: [], tools: [] })
  const live = new Map([
    ['mod-b', rec('mod-b')],
    ['mod-a', rec('mod-a')],
  ])
  const reg = createContributions(live, () => ({}), () => {}, () => {})
  live.get('mod-b').contexts.push(promptBlock('mod-b', 'context', 'hint', 'B 的常驻提示'))
  live.get('mod-a').contexts.push(promptBlock('mod-a', 'context', 'hint', 'A 的常驻提示'))
  const chat = { kind: 'private', chatId: 'private:1#qq/bot' }
  reg.addTurnReminder('mod-a', chat.chatId, '本轮召回')
  reg.addTurnReminder('mod-a', 'private:2#qq/bot', '别的房间')
  assert.deepEqual(reg.takeTurnReminders(chat.chatId), ['本轮召回'])
  assert.deepEqual(reg.takeTurnReminders(chat.chatId), [])
  assert.equal(reg.contextFor({ chat }), 'A 的常驻提示\n\nB 的常驻提示')
  reg.addTurnReminder('mod-b', chat.chatId, '工具执行中登记')
  assert.doesNotMatch(reg.contextFor({ chat }), /工具执行中登记/)
  live.delete('mod-b')
  assert.deepEqual(reg.takeTurnReminders(chat.chatId), [], '已卸载模块的提醒不带走')
})

test('插件指令、会话状态、轮次附注独立挂载，重读和重试不撤回未变的指令', async (t) => {
  let state = '晴天'
  const rule = promptBlock('voice', 'section', 'style', '语气自然')
  const weather = promptBlock('weather', 'context', 'sky', () => state)
  const turn = promptBlock('clock', 'turn', 'time', () => '当轮时间提示')
  const s = setup(t, Date.now(), [rule, weather, turn])
  const first = await s.send('private', OWNER, '今天呢')
  const agent = s.fake.agents.get(first.sessionId)
  assert.match(first.userText, /当轮时间提示/)
  assert.equal(agent.sections.get(rule.name).text(), '语气自然')
  assert.equal(agent.contexts.get(weather.name).text(), '晴天')
  state = '阴天'
  assert.equal(agent.contexts.get(weather.name).text(), '阴天')
  assert.equal(agent.contexts.get(weather.name).text(), '阴天')
  assert.equal(agent.sections.get(rule.name).text(), '语气自然')
  assert.ok(!agent.contexts.has(turn.name) && !agent.sections.has(turn.name))
})
