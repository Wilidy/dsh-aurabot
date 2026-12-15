import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../../packages/modules/memory/engine/index.ts'
import {
  openBotMemories,
  MemoryConflictError,
} from '../../packages/modules/memory/engine/store/store.ts'

// 复现群友日志：后台提炼一整轮跑完才提交，期间聊天把记忆写了一次，提交就报
// 「记忆已被其他操作更新，请重试」，计数和进度全丢，下一分钟又从头提炼，预算永远扣不掉。

const OWNER = '10000001'
const log = { info() {}, warn() {}, debug() {} }
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const extractCalls = (calls) => calls.filter((c) => c.system.includes('整理长期记忆'))

function chatRows(qqs, count = 20) {
  const t = Date.now() - 3600_000
  return qqs.flatMap((qq) =>
    Array.from({ length: count }, (_, i) => ({
      chatId: `private:${qq}#qq/adapter-onebot`,
      uid: qq,
      who: '小明' + qq.slice(-1),
      text: `我叫小明${qq.slice(-1)}，第 ${i} 句`,
      t: t + i,
      interaction: [qq],
    })),
  )
}

async function setup(t, { budget = 3, answer, storage } = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-extract-conflict-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: OWNER }],
    model: { provider: 'p', model: 'm' },
    memory: { dailyConsolidate: true, consolidateTimes: [], extractDailyBatches: budget },
  })
  const rows = chatRows(['30000001', '30000002', '30000003'])
  const today = dayKey()
  const hub = {
    chatLogDays: () => [today],
    chatLogOf: (day) => (day === today ? rows : []),
    deleteChatLog: () => {},
    speakersOf: () => [],
  }
  const calls = []
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        const call = { system, text: messages[0].content[0].text }
        calls.push(call)
        const out = (await answer?.(call)) ?? '[]'
        yield { type: 'text-delta', text: out }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  let repository, main, chat
  if (!storage) {
    const db = await testDatabase(t)
    repository = await openBotMemories(db)
    main = repository.open('')
    // 第二个句柄模拟同时在聊天、写记忆的其他操作（各自独立的操作上下文）。
    chat = repository.open('')
    storage = main
  }
  const engine = createMemoryStore({ storage, dsh, getConfig: () => cfg, hub, log })
  // 和插件里一样：每次调用都包在一个存储操作里。
  const call = (name, ...args) => (storage.run ? storage.run(() => engine[name](...args)) : engine[name](...args))
  return { cfg, calls, call, main, chat, storage, rows, engine }
}

const fact = (qq) =>
  JSON.stringify({
    facts: [{ op: 'add', text: `小明${qq.slice(-1)}喜欢乌龙茶`, speaker: qq, about_qq: qq, status: 'fact', tier: 2 }],
  })
const speakerOf = (text) => text.match(/\((\d{8})\)/)?.[1] || ''

test('提炼途中别的操作写了记忆：结果照样落盘，不重跑模型，每日预算照样扣', async (t) => {
  let n = 0
  const s = await setup(t, {
    budget: 3,
    answer: async (call) => {
      if (!call.system.includes('整理长期记忆')) return '{"insights":[],"style":[]}'
      // 模型还在生成时，聊天那边提交了一次记忆写入。
      await s.chat.run(() => s.chat.save({ ...s.chat.load(), chatWrites: ++n }))
      return fact(speakerOf(call.text))
    },
  })
  // 模拟后台每分钟 tick 一次，连续 6 分钟。
  for (let minute = 0; minute < 6; minute++) await s.call('tick').catch(() => {})

  const extracts = extractCalls(s.calls)
  assert.equal(extracts.length, 3, '每日预算 3 批，只能调 3 次提炼')
  // 同一批聊天没有被重复提炼。
  assert.equal(new Set(extracts.map((c) => c.text)).size, extracts.length)

  const state = s.main.snapshot()
  assert.deepEqual(state.extractBatches, { day: dayKey(), count: 3 })
  assert.equal(state.chatWrites, n, '聊天那边的写入没被覆盖')
  const teas = state.items.filter((m) => m.text.includes('乌龙茶')).map((m) => m.about)
  assert.deepEqual(teas.sort(), ['30000001', '30000002', '30000003'])
})

test('写入一直冲突时先不调模型，并退避而不是每分钟重来', async (t) => {
  const committed = { items: [] }
  let checkpoints = 0
  const storage = {
    load: () => structuredClone(committed),
    snapshot: () => structuredClone(committed),
    save() {},
    async checkpoint() {
      checkpoints++
      throw new MemoryConflictError()
    },
    refresh() {},
    close() {},
  }
  const s = await setup(t, { budget: 3, storage, answer: () => '[]' })
  for (let minute = 0; minute < 5; minute++) await s.engine.tick()
  assert.equal(extractCalls(s.calls).length, 0, '预算没落盘就不调模型')
  const afterFirst = checkpoints
  assert.ok(afterFirst > 0)
  // 第一次失败后进入退避：后面几分钟没有再尝试提炼。
  await s.engine.tick()
  assert.equal(checkpoints, afterFirst)
})

test('定时整理和空闲提炼同时触发、聊天也在写：总调用不超过预算，同一批不提炼两次', async (t) => {
  let n = 0
  const s = await setup(t, {
    budget: 2,
    answer: async (call) => {
      if (!call.system.includes('整理长期记忆')) return '{"insights":[],"style":[]}'
      await s.chat.run(() => s.chat.save({ ...s.chat.load(), chatWrites: ++n }))
      return fact(speakerOf(call.text))
    },
  })
  const results = await Promise.allSettled([
    s.call('tick'),
    s.call('consolidate', { includeToday: true }),
    s.call('tick'),
    s.call('consolidate', { includeToday: true }),
  ])
  for (let minute = 0; minute < 3; minute++) await s.call('tick').catch(() => {})
  await s.call('consolidate', { includeToday: true }).catch(() => {})
  assert.ok(results.some((r) => r.status === 'fulfilled'))
  const extracts = extractCalls(s.calls)
  assert.equal(extracts.length, 2)
  assert.equal(new Set(extracts.map((c) => c.text)).size, 2)
  assert.equal(s.main.snapshot().extractBatches.count, 2)
})
