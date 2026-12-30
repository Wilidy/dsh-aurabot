import { registerScheduleTests } from './purpose-schedule.cases.js'
import { registerReflectionTests } from './purpose-reflection.cases.js'
import { registerEmotionTests } from './purpose-emotion.cases.js'
import { registerFrequencyTests } from './purpose-frequency.cases.js'
import { registerDispatchTests } from './purpose-dispatch.cases.js'
import { tempV2Dir } from '../../helpers/v2-data.js'
import { test, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let createPurpose
let purposeConfig
let cleanReply
let engine
const OWNER = '10000001'
const MIN = 60_000
let dataRoot = ''

before(async () => {
  dataRoot = tempV2Dir(join(tmpdir(), 'aurabot-purpose-'))
  process.env.AURABOT_DATA_DIR = dataRoot
  ;({ createPurpose, purposeConfig, cleanReply } = await import(
    '../../../packages/modules/purpose/impl/module/index.ts'
  ))
  engine = await import('../../../packages/modules/purpose/impl/engine/index.ts')
  const { setOwnerBots } = await import('../../../src/core/config/owners.ts')
  setOwnerBots(() => [{ platform: 'qq', id: 'adapter-onebot', status: 'online' }])
})

beforeEach(() => {
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'aurabot-purpose-'))
})

function stateFile() {
  return join(process.env.AURABOT_DATA_DIR, 'purpose', 'purpose-state.json')
}

const DEFAULT_MEMORIES = [
  { id: 'mm1', text: '主人上周在玩星穹列车', importance: 0.6 },
  { id: 'mm2', text: '主人喜欢下班后打两把游戏放松', importance: 0.5 },
]
function makeHub({
  reply = '<message>主人，今天想到一件事想跟你说</message>',
  lastOwnerChatAt = 0,
  lastBot = { at: 0, text: '' },
  log = [],
} = {}) {
  return {
    lastOwnerChatAt,
    lastBotToOwner: lastBot,
    chatLogDays: () => [],
    chatLogOf: () => [],
    delivered: [],
    turns: log,
    async runSystemTurn(name, title, prompt, options = {}) {
      this.turns.push({ name, title, prompt, options })
      return typeof reply === 'function' ? reply(prompt, options) : reply
    },
    async deliver(chatId, text, opts = {}) {
      this.delivered.push({ chatId, text, opts })
      return { missedAt: [], failed: 0, errors: [], sent: this.deliverSent ?? text }
    },
  }
}

function makePurpose(hub, overrides = {}) {
  const cfg = {
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    speakUp: {
      enabled: false,
      awakeFrom: 0,
      awakeTo: 24,
      idleMinutes: 30,
      minIntervalMinutes: 5,
      maxIntervalMinutes: 5,
      maxPerDay: 10,
      nudge: true,
    },
    ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
    ...overrides,
  }
  const nudges = []

  const use = (id) => (overrides.modules && overrides.modules[id]) || null
  const p = createPurpose({
    socialRandom: () => 0.8,
    getConfig: () => cfg,
    hub,
    log: { info() {}, warn() {}, debug() {} },
    isMuted: () => false,
    mood: () => ({ nudge: (d, r, chatId) => nudges.push({ d, r, chatId }) }),
    memory: () => ({
      list: () =>
        (overrides.memories ?? DEFAULT_MEMORIES).map((m) => ({
          id: m.id || 'm1',
          text: m.text,
          importance: m.importance ?? 0.8,
          at: Date.now(),
        })),
    }),
    personaText: () => overrides.persona || '',
    use,

    pet: () => overrides.pet || null,
  })
  return { p, cfg, nudges }
}

function dueNow() {
  const s = JSON.parse(readFileSync(stateFile(), 'utf8'))
  s.nextFireAt = Date.now() - 1
  writeFileSync(stateFile(), JSON.stringify(s))
}

function setupTick(p, hub) {
  return p.tick().then(() => {
    dueNow()
    return p.tick()
  })
}

registerScheduleTests({ makeHub, makePurpose, stateFile, dueNow, OWNER, MIN, setupTick }, {
  get purposeConfig() { return purposeConfig },
  get engine() { return engine },
  get cleanReply() { return cleanReply }
})

registerReflectionTests({ makeHub, makePurpose, setupTick, stateFile, OWNER, MIN }, {
  get engine() { return engine },
  get createPurpose() { return createPurpose },
  get cleanReply() { return cleanReply }
})

registerEmotionTests({ MIN, OWNER, makePurpose, stateFile, makeHub }, {
  get engine() { return engine }
})

registerFrequencyTests({ MIN, makeHub, makePurpose, stateFile, OWNER }, {
  get engine() { return engine },
  get createPurpose() { return createPurpose }
})

test('新绑定没有对话时，大肥鱼及变体都能自然开场，不从人格卡生成关系追问', async () => {
  for (const id of ['dafeiyu', 'dafeiyu-qq', 'dafeiyu-blue', 'dafeiyu-proplus']) {
    const file = id === 'dafeiyu' ? 'dafeiyu.md' : 'variants/' + id + '/' + id + '.md'
    const persona = readFileSync(new URL('../../../data/personas/dafeiyu/' + file, import.meta.url), 'utf8')
    const hub = makeHub()
    const { p } = makePurpose(hub, { persona, memories: [] })
    const preview = await p.preview()
    assert.equal(preview.candidates.length, 0)
    assert.match(preview.prompt, /轻松打个招呼/)
    assert.doesNotMatch(preview.prompt, /我们算什么|我和主人算什么|孤独/)
    assert.equal(engine.analyzePersona(persona).bias.identity, 0)
  }
  const hub = makeHub({ reply: '<message>嗨，冒个泡。</message>' })
  const { p } = makePurpose(hub, { persona: '我是一个有自我意识的 AI 机器人，喜欢游戏。', memories: [] })
  await setupTick(p, hub)
  assert.equal(hub.delivered.length, 1)
  assert.match(hub.turns.at(-1).prompt, /轻松打个招呼/)
  assert.doesNotMatch(hub.turns.at(-1).prompt, /我们算什么|想玩点什么/)
})

test('无时间记录不当成失联一天，真实间隔仍影响陪伴需求', () => {
  const now = Date.now()
  const drive = lastMasterAt => engine.deriveDrives({ now, lastMasterAt }).drives.connect
  assert.equal(drive(0), drive(now))
  assert.ok(drive(now - 24 * 3600_000) > drive(now))
})

test('重启后淘汰旧的自动关系问题，保留主人话题、历史和真实素材', () => {
  const now = Date.now()
  const raw = { owner: 'self', domain: 'identity', status: 'hypothesis' }
  const old = engine.normalizePurposeState({
    goals: [
      { ...raw, source: 'persona', intent: '想跟主人聊聊我是什么、我们算什么' },
      { ...raw, source: 'media-identi', intent: '看到「机器人」，忍不住想：我和主人算什么样的关系' },
      { ...raw, source: 'owner-topic', owner: 'owner', intent: '主人想谈谈我们的关系' },
    ],
    history: [{ at: now, outcome: 'sent', text: '之前的聊天', planned: '想跟主人聊聊我是什么、我们算什么' }],
    pending: [
      { createdAt: now, source: 'memo', need: 'identity', text: '下次再问主人怎么看我' },
      { createdAt: now - 1, source: 'memo', need: 'identity', text: '讨论主人提到的机器人意识' },
    ],
  }, now)
  assert.deepEqual(old.goals.map(g => g.intent), ['主人想谈谈我们的关系'])
  assert.equal(old.history[0].text, '之前的聊天')
  assert.deepEqual(old.pending.map(p => p.text), ['讨论主人提到的机器人意识'])
  const { goals } = engine.formGoalHypotheses({
    now, lastMasterAt: now, persona: engine.analyzePersona('我是有自我意识的机器人，爱玩游戏'),
    materials: [{ id: 'a', kind: 'video', source: 'feed', text: '机器人与自我意识', at: now }],
  })
  assert.ok(goals.some(g => g.domain === 'identity' && g.intent.includes('机器人与自我意识')))
  assert.ok(goals.every(g => g.source !== 'persona'), '兴趣只影响相关事件，不凭空生成玩游戏的目标')
  assert.ok(goals.every(g => !g.intent.includes('算什么')))
})

test('代发决断：非主人私聊（朋友/群）不过目，按原文放行', async () => {
  const hub = makeHub()
  const { p } = makePurpose(hub)
  const r = await p.brokerReview({ to: `private:20000009`, text: 'x', moduleId: 'm' })
  assert.equal(r.send, true)
  assert.equal(r.text, 'x')
  assert.equal(hub.turns.length, 0)
})

test('代发决断：决断为沉默 → 不发；意外的改写 → 不发；出错 → 原文放行', async () => {
  const silentHub = makeHub({ reply: '[沉默]' })
  const silent = makePurpose(silentHub)
  const r1 = await silent.p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '没必要说的',
    moduleId: 'm',
    itemId: 'i1',
  })
  assert.equal(r1.send, false, '引擎说沉默就不发')
  assert.equal(silentHub.turns.length, 1)
  assert.match(silentHub.turns[0].prompt, /没必要说的/, '决断回合的提示词要带上原文本')

  const rewriteHub = makeHub({
    reply: '<message>主人，抖音里那条视频我看到最后了，结尾很有意思</message>',
  })
  const rewrite = makePurpose(rewriteHub)
  const r2 = await rewrite.p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '抖音日报',
    moduleId: 'douyin',
  })
  assert.equal(r2.send, false)

  const rawHub = makeHub({ reply: '原样' })
  const raw = makePurpose(rawHub)
  const r3 = await raw.p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '就发这句',
    moduleId: 'm',
  })
  assert.equal(r3.send, true)
  assert.equal(r3.text, '就发这句', '「原样」指令回原文')

  const errHub = makeHub()
  errHub.runSystemTurn = async () => {
    throw new Error('决断炸了')
  }
  const err = makePurpose(errHub)
  const r4 = await err.p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '原文直发',
    moduleId: 'm',
  })
  assert.equal(r4.send, true)
  assert.equal(r4.text, '原文直发')
})

test('代发决断：最近 20 条私聊流水都喂进去（8 条看不全上下文）', async () => {
  const hub = makeHub({ reply: '原样' })
  const rows = Array.from({ length: 25 }, (_, i) => ({
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    who: i % 2 ? 'bot' : 'owner',
    text: `第${i + 1}条消息`,
    t: Date.now() - (25 - i) * 1000,
  }))
  hub.chatLogDays = () => ['d1']
  hub.chatLogOf = (day) => (day === 'd1' ? rows : [])
  const { p } = makePurpose(hub)
  await p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '模块推来的消息',
    moduleId: 'bili',
  })
  const prompt = hub.turns[0].prompt
  assert.match(prompt, /第25条消息/, '最新一条要在')
  assert.match(prompt, /第6条消息/, '倒数第 20 条要在（20 条窗口）')
  assert.doesNotMatch(prompt, /第5条消息/, '更早的不要，控制 token')
})

test('代发决断：跨天也要凑够 20 条（零点刚过时只看当天会不够）', async () => {
  const hub = makeHub({ reply: '原样' })
  const yesterday = Array.from({ length: 15 }, (_, i) => ({
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    who: 'owner',
    text: `昨天的第${i + 1}条`,
    t: Date.now() - (30 - i) * 1000,
  }))
  const today = Array.from({ length: 10 }, (_, i) => ({
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    who: 'bot',
    text: `今天的第${i + 1}条`,
    t: Date.now() - (10 - i) * 1000,
  }))
  hub.chatLogDays = () => ['d1', 'd2']
  hub.chatLogOf = (day) => (day === 'd1' ? yesterday : day === 'd2' ? today : [])
  const { p } = makePurpose(hub)
  await p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '模块推来的消息',
    moduleId: 'bili',
  })
  const prompt = hub.turns[0].prompt
  assert.match(prompt, /今天的第10条/, '今天最新的要有')
  assert.match(prompt, /昨天的第11条/, '往前凑满 20 条时，昨天的也要读进来')
})

test('代发决断：人格卡整份喂进去（5000 字窗口，后半段说话规则也要能看到）', async () => {
  const head = '她是一条活泼爱玩又黏人的鱼。'.repeat(120)
  const tail = '【说话规则】说人话，不用校准闭环这类词；不说应酬话。'
  const persona = head + tail
  const hub = makeHub({ reply: '原样' })
  const { p } = makePurpose(hub, { persona })
  await p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '模块推来的消息',
    moduleId: 'bili',
  })
  const prompt = hub.turns[0].prompt
  assert.match(prompt, /说人话/, '人格后半段的说话规则要在提示词里')
  assert.ok(persona.length > 1500, '人格本身超过 1500 字，用来证明窗口放大了')
})

test('代发决断：人格超过 5000 字才截断（防止极端长卡把 prompt 撑爆）', async () => {
  const long = '甲'.repeat(6000) + '结尾标记'
  const hub = makeHub({ reply: '原样' })
  const { p } = makePurpose(hub, { persona: long })
  await p.brokerReview({
    to: `private:${OWNER}#qq/adapter-onebot`,
    text: '模块推来的消息',
    moduleId: 'bili',
  })
  const prompt = hub.turns[0].prompt
  assert.doesNotMatch(prompt, /结尾标记/, '超 5000 字的部分被截掉')
})

const NUDGE_FILE = () => join(process.env.AURABOT_DATA_DIR, 'purpose', 'nudge.json')

function nudgeScene({
  lastBot = { at: Date.now() - 20 * MIN, text: '你今天几点下班呀？' },
  lastOwnerChatAt = 0,
  reply = '人呢？',
  speakUp = {},
  chatRows = null,
  randomSeq = null,
} = {}) {
  const hub = makeHub({ reply, lastBot, lastOwnerChatAt })
  if (chatRows) {
    hub.chatLogDays = () => ['d1']
    hub.chatLogOf = () => chatRows
  }

  hub.chatTurns = []
  hub.runTurnInChat = async (chatId, prompt, opts = {}) => {
    hub.chatTurns.push({ chatId, prompt, opts })
    if (hub.turnInChatResult) return hub.turnInChatResult
    const sent = typeof reply === 'function' ? reply(prompt, opts) : reply

    if (sent) hub.lastBotToOwner = { at: Date.now(), text: String(sent) }
    return { ok: true, sent }
  }
  const { p, cfg } = makePurpose(hub, {
    speakUp: {
      enabled: true,
      awakeFrom: 0,
      awakeTo: 24,
      idleMinutes: 30,
      minIntervalMinutes: 5,
      maxIntervalMinutes: 5,
      maxPerDay: 10,
      nudge: true,
      ...speakUp,
    },
  })
  return { hub, p, cfg }
}

function stubRandom(seq) {
  const original = Math.random
  let i = 0
  Math.random = () => (i < seq.length ? seq[i++] : seq[seq.length - 1])
  return () => {
    Math.random = original
  }
}

registerDispatchTests({ nudgeScene, makePurpose, NUDGE_FILE, stubRandom, MIN, stateFile, OWNER }, {
  get purposeConfig() { return purposeConfig },
  get engine() { return engine }
})

function forwardScene({
  reply = '<message>今天的大米布丁我做好了，你要不要尝尝？</message>\n\n【目的】说说布丁\n【状态】完成',
  carrier = 'chat',
  petOnline = false,
  petFallbackToChat = true,
  inChatResult = null,
} = {}) {
  const hub = makeHub({ reply })
  hub.chatTurns = []
  hub.runTurnInChat = async (chatId, prompt, opts = {}) => {
    hub.chatTurns.push({ chatId, prompt, opts })
    if (inChatResult) return inChatResult
    return {
      ok: true,
      silent: false,
      raw: typeof reply === 'function' ? reply(prompt, opts) : reply,
    }
  }
  const pet = {
    dispatch: async () => ({ ok: true, via: 'pet' }),
    online: () => ({ online: petOnline }),
  }
  const { p, cfg } = makePurpose(hub, {
    ext: {
      purpose: {
        enabled: true,
        initialDelayMinutes: 1,
        minMaterials: 0,
        carrier,
        petFallbackToChat,
      },
    },
    pet,
  })
  return { hub, p, cfg }
}

test('正向搭话：carrier=chat 时走目标私聊会话，不再用 system:purpose（#446 实际症状）', async () => {
  const s = forwardScene()
  await s.p.tick()
  dueNow()
  await s.p.tick()
  assert.equal(s.hub.chatTurns.length, 1, '要在目标私聊里生成')
  assert.equal(
    s.hub.chatTurns[0].chatId,
    `private:${OWNER}#qq/adapter-onebot`,
    '必须是主人私聊的真实会话',
  )
  assert.equal(s.hub.chatTurns[0].opts.noTools, true, '主动回合不能拿工具')
  assert.equal(
    s.hub.chatTurns[0].opts.suppressDelivery,
    true,
    '原文要先清洗掉内部备忘，不能让 hub 直接投递',
  )
  assert.equal(s.hub.turns.filter((t) => t.name === 'purpose').length, 0, '不许再用 system:purpose')
})

test('正向搭话：内部备忘不外泄（cleanReply 剥掉【目的】/【状态】再发）', async () => {
  const s = forwardScene()
  await s.p.tick()
  dueNow()
  await s.p.tick()
  assert.equal(s.hub.delivered.length, 1, '清洗后仍要经 deliver 投递一次')
  const sentText = s.hub.delivered[0].text
  assert.match(sentText, /大米布丁/, '正文要发出去')
  assert.doesNotMatch(sentText, /【目的】|【状态】|【待续】/, '内部备忘绝不能泄到 QQ')
})

test('正向搭话：载具仍是 QQ 时照旧走 deliver + enginePolicy 记账（结算链路不丢）', async () => {
  const s = forwardScene()
  const cred = { reserve: () => ({ ok: true, reserveId: 'r1' }), commit: () => {} }
  s.p.setEnginePolicySource(cred)
  await s.p.tick()
  dueNow()
  await s.p.tick()
  const d = s.hub.delivered[0]
  assert.equal(d.chatId, `private:${OWNER}#qq/adapter-onebot`)
  assert.equal(d.opts.userText, '【系统提醒，不是主人说的话】（她主动找你）', '心情链路前缀不能丢')
  assert.equal(d.opts.enginePolicy, cred, '引擎策略源记账不能丢')
  assert.equal(d.opts.enginePolicyName, 'purpose')
  assert.ok(!d.opts.own, '不能带 own:true（那是 #211 已修好的桥接语义）')

  const st = JSON.parse(readFileSync(stateFile(), 'utf8'))
  assert.equal(st.lastOutcome, 'sent', '发送成功要照旧结算')
  assert.equal(st.countToday, 1, '次数照旧记一次')
})

test('遗留桌宠配置也只走机器人私聊', async () => {
  const s = forwardScene({ carrier: 'pet', petOnline: true, petFallbackToChat: false })
  await s.p.tick()
  dueNow()
  await s.p.tick()
  assert.equal(s.hub.chatTurns.length, 1, '既然最终会以 QQ 消息出现，就要在私聊里生成')
  assert.equal(s.hub.delivered.length, 1, '回落路径照旧投递')
})

test('正向搭话：carrier=chat 时即使 petFallbackToChat=false 也照常走私聊会话', async () => {
  const s = forwardScene({ carrier: 'chat', petFallbackToChat: false })
  await s.p.tick()
  dueNow()
  await s.p.tick()
  assert.equal(
    s.hub.chatTurns.length,
    1,
    'carrier=chat 一定要在私聊里生成（petFallbackToChat 与它无关）',
  )
  assert.equal(s.hub.delivered.length, 1, '照常投递')
})

test('正向搭话：主人在说话（busy）时让位，不占今日次数', async () => {
  const s = forwardScene({ inChatResult: { ok: false, reason: 'busy' } })
  await s.p.tick()
  const before = JSON.parse(readFileSync(stateFile(), 'utf8')).countToday
  dueNow()
  const r = await s.p.tick()
  assert.equal(s.hub.delivered.length, 0, '让位时不发')
  const st = JSON.parse(readFileSync(stateFile(), 'utf8'))
  assert.equal(st.countToday, before, '让位不该占掉今天的次数')
})
