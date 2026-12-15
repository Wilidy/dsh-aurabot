import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize } from '../../src/core/config/index.ts'
import { createModules } from '../../src/core/module/kernel/create.ts'
import { seedPersonas } from '../../src/persona/personas.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { stableDefaultBot } from '../../src/core/bot/default-bot.ts'
import * as moodMod from '../../packages/modules/mood/index.ts'

const SELF = '3141592653'
const OLD = 'adapter-onebot'
const NEW = 'adapter-onebot-notrainmeow'

function withTempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mood-follow-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  seedPersonas(true)
  return dir
}

const moodDir = (botId) => join(dataDir('modules-data', 'mood'), 'bots', 'qq', botId)
const moodFile = (botId) => join(moodDir(botId), 'mood.json')
const read = (botId) => JSON.parse(readFileSync(moodFile(botId), 'utf8'))

function seed(botId, state) {
  mkdirSync(moodDir(botId), { recursive: true })
  writeFileSync(moodFile(botId), JSON.stringify(state), 'utf8')
}

function oldMood(at = Date.now()) {
  return {
    value: 30,
    at,
    reason: '子曰说她画得丑',
    reasonAt: at,
    reasonChat: `group:777#qq/${OLD}`,
    history: [
      { at: at - 5000, from: 60, to: 45, reason: '被冷落', chatId: `group:777#qq/${OLD}` },
      { at, from: 45, to: 30, reason: '子曰说她画得丑', chatId: `group:777#qq/${OLD}` },
    ],
    emotions: { sad: 0.6 },
    emotionsAt: at,
  }
}

function bot(id, { selfId = SELF, status = 'online' } = {}) {
  return { platform: 'qq', id, selfId, status }
}

async function boot(t, bots, { profiles = [], bindings = [] } = {}) {
  const cfg = normalize({
    enabled: true,
    profileBindings: bindings,
    persona: { current: 'dafeiyu', dataOwner: 'dafeiyu' },
    mood: { enabled: true, halfLifeHours: 24, base: 60, judge: false },
  })
  const mods = createModules({
    ctx: {},
    core: {
      http: { query: (req) => req.query || {}, body: async (req) => req.body || {}, send() {} },
      bots,
    },
    getConfig: () => cfg,
    setConfig() {},
    logger: {
      info() {},
      warn() {},
      debug() {},
      error() {},
      child() {
        return this
      },
    },
    version: '2.0.0',
    builtins: [{ id: 'mood', ...moodMod }],
    initialServices: { 'bot-profiles': { all: () => profiles } },
  })
  t.after(() => mods.dispose())
  await mods.boot()
  return mods
}

const profile = (botId, selfId = SELF) => ({ instance: botId, platform: 'qq', botId, selfId })

test('同一个 QQ 换了连接方式，心情跟着号走，旧的那份不动、重启不重复', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood())
  const before = readFileSync(moodFile(OLD), 'utf8')
  const bots = [bot(NEW)]
  const mods = await boot(t, bots, { profiles: [profile(OLD), profile(NEW)] })
  const mood = mods.use('mood')

  const s = mood.state({ platform: 'qq', botId: NEW })
  assert.equal(s.value, 30)
  assert.equal(s.reason, '子曰说她画得丑')
  assert.equal(s.reasonChat, `group:777#qq/${NEW}`)
  assert.deepEqual(
    s.history.map((h) => h.chatId),
    [`group:777#qq/${NEW}`, `group:777#qq/${NEW}`],
  )
  assert.deepEqual(read(NEW).account, { platform: 'qq', selfId: SELF })
  assert.equal(readFileSync(moodFile(OLD), 'utf8'), before, '旧实例的心情原样保留')
  assert.deepEqual(
    readdirSync(moodDir(NEW)).filter((n) => n.startsWith('mood.backup')),
    [],
    '新实例原本是空的，不需要备份',
  )

  await mods.dispose()
  const again = await boot(t, bots, { profiles: [profile(OLD), profile(NEW)] })
  assert.equal(again.use('mood').state({ platform: 'qq', botId: NEW }).history.length, 2)
})

test('不同 QQ 号的心情不会被并到一起', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood())
  const mods = await boot(t, [bot(NEW, { selfId: '10002' })], {
    profiles: [profile(OLD), profile(NEW, '10002')],
  })
  const s = mods.use('mood').state({ platform: 'qq', botId: NEW })
  assert.equal(s.value, 60)
  assert.equal(s.history.length, 0)
})

test('上线事件到来时接上心情；换回原来的连接时，新聊出的心情也带回去并先备份', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood(Date.now() - 60_000))
  const bots = []
  const mods = await boot(t, bots, { profiles: [profile(OLD)] })
  bots.push(bot(NEW))
  await mods.emit('login-added', { platform: 'qq', botId: NEW, selfId: SELF, bot: bots[0] })
  const mood = mods.use('mood')
  assert.equal(mood.state({ platform: 'qq', botId: NEW }).reason, '子曰说她画得丑')

  mood.nudge(20, '子曰道歉了', `group:777#qq/${NEW}`, { platform: 'qq', botId: NEW })
  await mods.dispose()

  // 换回旧连接，而且旧实例的档案已经删掉：靠新实例里记下的账号认出来。
  const back = await boot(t, [bot(OLD)], { profiles: [] })
  const s = back.use('mood').state({ platform: 'qq', botId: OLD })
  assert.equal(s.reason, '子曰道歉了')
  assert.equal(s.reasonChat, `group:777#qq/${OLD}`)
  assert.equal(s.history.length, 3)
  const backups = readdirSync(moodDir(OLD)).filter((n) => n.startsWith('mood.backup'))
  assert.equal(backups.length, 1, '旧实例原本有心情，覆盖前先备份')
})

test('沙盒和没有号码的连接不参与合并', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood())
  const mods = await boot(t, [{ platform: 'sandbox', id: 'sandbox-bot', status: 'online' }], {
    profiles: [profile(OLD)],
  })
  assert.equal(existsSync(moodFile('sandbox-bot')), false)
  assert.ok(mods.use('mood'))
})

test('默认机器人不随连接先后变化：在线的真实账号优先，按主人绑定和名字排序', () => {
  const a = bot('adapter-onebot')
  const b = bot('adapter-onebot-notrainmeow')
  const sandbox = { platform: 'sandbox', id: 'sandbox-bot', status: 'online' }
  const offline = bot('adapter-zzz', { status: 'offline' })
  assert.deepEqual(stableDefaultBot([sandbox, b, a]), { platform: 'qq', botId: a.id })
  assert.deepEqual(stableDefaultBot([a, b, sandbox]), { platform: 'qq', botId: a.id })
  assert.deepEqual(
    stableDefaultBot([a, b], [{ platform: 'qq', botId: b.id }]),
    { platform: 'qq', botId: b.id },
  )
  assert.deepEqual(stableDefaultBot([offline, b]), { platform: 'qq', botId: b.id })
  assert.deepEqual(stableDefaultBot([sandbox]), { platform: 'sandbox', botId: 'sandbox-bot' })
})

const bindTo = (botId, profile) => ({ platform: 'qq', botId, profile })

test('手动绑定档案：换了号也能接上选定那一份的心情', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood())
  const before = readFileSync(moodFile(OLD), 'utf8')
  const mods = await boot(t, [bot(NEW, { selfId: '10086' })], {
    profiles: [profile(OLD), profile(NEW, '10086')],
    bindings: [bindTo(NEW, JSON.stringify(['qq', OLD]))],
  })
  const s = mods.use('mood').state({ platform: 'qq', botId: NEW })
  assert.equal(s.reason, '子曰说她画得丑')
  assert.equal(s.reasonChat, `group:777#qq/${NEW}`)
  assert.deepEqual(read(NEW).account, { platform: 'qq', selfId: '10086' })
  assert.equal(readFileSync(moodFile(OLD), 'utf8'), before, '选定的那份不动')
})

test('手动绑定成「只用自己的」：同一个号也不再自动接旧心情', async (t) => {
  withTempDataDir(t)
  seed(OLD, oldMood())
  const mods = await boot(t, [bot(NEW)], {
    profiles: [profile(OLD), profile(NEW)],
    bindings: [bindTo(NEW, '@self')],
  })
  const s = mods.use('mood').state({ platform: 'qq', botId: NEW })
  assert.notEqual(s.reason, '子曰说她画得丑')
  assert.equal((s.history || []).length, 0)
})
