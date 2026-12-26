import { registerFactsTests } from './memory-p1-facts.cases.js'
import { registerVisibilityTests } from './memory-p1-visibility.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { readMemoryState, writeMemoryState } from '../helpers/memory-state.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'

const OWNER = '10000001'
const A = '30000001'
const B = '30000002'
const BOT = '20000001'
const DAY = 86400_000
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const log = { info() {}, warn() {}, debug() {} }
const privateChat = (qq) => ({
  kind: 'private',
  chatId: `private:${qq}#qq/adapter-onebot`,
  userId: qq,
  nickname: '小明',
})
const groupChat = (id) => ({ kind: 'group', chatId: `group:${id}#qq/adapter-onebot`, groupId: id })

function setup(t, answer = () => '[]', patch = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-memory-p1-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const logs = new Map()
  const calls = []
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    model: { provider: 'p', model: 'm' },
    ...patch,
  })
  const hub = {
    chatLogDays: () => [...logs.keys()].sort(),
    chatLogOf: (d) => logs.get(d) || [],
    deleteChatLog: (d) => logs.delete(d),
    speakersOf: () => [],
  }
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        const text = messages[0].content[0].text
        calls.push({ system, text })
        const out = await answer({ system, text, calls })
        if (out instanceof Error) throw out
        yield { type: 'text-delta', text: out || '[]' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const make = () =>
    createMemoryStore({ dsh, accountSelfId: () => 'self', getConfig: () => cfg, hub, log })
  const state = () => readMemoryState(dir)
  const putState = (s) => writeMemoryState(dir, s)
  t.after(() => {
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return { cfg, hub, logs, calls, make, state, putState }
}

const row = (chatId, uid, text, t = Date.now() - 3600_000) => ({
  chatId,
  uid,
  who: uid === BOT ? 'bot' : '小明',
  text,
  t,
  interaction: uid === BOT ? [] : [uid],
})
const extractCalls = (s) => s.calls.filter((x) => x.system.includes('整理长期记忆'))
const reflectCalls = (s) => s.calls.filter((x) => x.system.includes('回顾自己和'))

registerFactsTests({ setup, privateChat, A, B, groupChat, log, dayKey, row, extractCalls, BOT, OWNER })

registerVisibilityTests({ setup, A, OWNER, B, dayKey, row, privateChat, groupChat, DAY, extractCalls, reflectCalls })

test('清理前的流水不占提炼预算，当天仍可从新私聊生成事实和相处经验', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-12T14:00:00') })
  const chatId = `private:${A}#qq/adapter-onebot`
  const resetAt = Date.now() - 5 * 60_000
  const s = await setup(
    t,
    ({ system }) =>
      system.includes('整理长期记忆')
        ? JSON.stringify([{ text: '小明最近在学习水彩', about_qq: A, speaker: A, importance: 0.7 }])
        : '{"insights":["可以问问他最近画了什么"],"style":[]}',
    {
      memory: {
        extractIdleMinutes: 1,
        extractMinLines: 2,
        extractDailyBatches: 1,
        gistEnabled: false,
        shortTerm: false,
      },
    },
  )
  s.hub.memoryResetAt = (qq) => (qq === A ? resetAt : 0)
  s.putState({ items: [], reflectedAt: { [chatId]: resetAt - 1000 } })
  const forgotten = (id, qq) => ({
    ...row(id, qq, '不应再进入模型的旧内容', resetAt - 2000),
    forgottenAt: resetAt,
  })
  s.logs.set(dayKey(), [
    forgotten(`private:${B}#qq/adapter-onebot`, B),
    forgotten(chatId, A),
    row(chatId, A, '我最近在学习水彩', resetAt + 1000),
  ])
  const mem = s.make()
  await mem.tick()
  assert.equal(extractCalls(s).length, 0, '清理前的行不算新聊天条数')
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  assert.equal(s.state().extractBatches.count, 1, '只有含新消息的批次占预算')
  assert.equal(extractCalls(s).length, 1)
  assert.match(extractCalls(s)[0].text, /学习水彩/)
  assert.doesNotMatch(extractCalls(s)[0].text, /旧内容/)
  assert.equal(mem.list('').find((item) => item.about === A)?.text, '小明最近在学习水彩')
  assert.equal(reflectCalls(s).length, 1, '清理前当天整理过也可以重新写经验')
})

test('群内仅按在场发言人查找名称关系，不覆盖已有账号或其他群的关系', t => {
  const s = setup(t)
  const room = groupChat('777')
  s.putState({
    items: [], profiles: { [A]: { name: '小明', alias: '明明' } },
    relations: [
      { chatId: room.chatId, subj: '明明', pred: '认识', obj: '小河' },
      { chatId: room.chatId, subj: '小明', subjQq: B, pred: '认识', obj: '小鱼' },
      { chatId: groupChat('778').chatId, subj: '小明', pred: '认识', obj: '小叶' },
    ],
  })
  const mem = s.make()
  assert.equal(mem.lookupPerson(room, A, [A]).message, '明明 认识 小河')
  assert.equal(mem.lookupPerson(room, A, [B]).message, '没什么印象')
})
