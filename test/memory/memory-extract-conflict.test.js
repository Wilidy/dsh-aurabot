import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../../packages/modules/memory/engine/index.ts'
import { CONFLICT_RETRIES } from '../../packages/modules/memory/engine/consolidate.ts'
import {
  openBotMemories,
  MemoryConflictError,
} from '../../packages/modules/memory/engine/store/store.ts'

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
    chat = repository.open('')
    storage = main
  }
  const engine = createMemoryStore({ storage, dsh, getConfig: () => cfg, hub, log })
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
      await s.chat.run(() => s.chat.save({ ...s.chat.load(), chatWrites: ++n }))
      return fact(speakerOf(call.text))
    },
  })
  for (let round = 0; round < 6; round++) {
    await s.call('tick')
    for (const chatId of new Set(s.rows.map((row) => row.chatId))) {
      const result = await s.call('organizeMemory', chatId)
      assert.equal(result.ok, true, result.message)
    }
  }

  const extracts = extractCalls(s.calls)
  assert.equal(extracts.length, 3, '每日预算 3 批，只能调 3 次提炼')
  assert.equal(new Set(extracts.map((c) => c.text)).size, extracts.length)

  const state = s.main.snapshot()
  assert.deepEqual(state.extractBatches, { day: dayKey(), count: 3 })
  assert.equal(state.chatWrites, n, '聊天那边的写入没被覆盖')
  const teas = state.items.filter((m) => m.text.includes('乌龙茶')).map((m) => m.about)
  assert.deepEqual(teas.sort(), ['30000001', '30000002', '30000003'])
})

test('自主整理预算写入持续冲突时有限重试，维护不重调模型', async (t) => {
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
  await assert.rejects(s.call('organizeMemory', s.rows[0].chatId), MemoryConflictError)
  assert.equal(extractCalls(s.calls).length, 0, '预算没落盘就不调模型')
  const afterFirst = checkpoints
  assert.equal(afterFirst, 2 + CONFLICT_RETRIES)
  for (let minute = 0; minute < 5; minute++) await s.engine.tick()
  assert.equal(checkpoints, afterFirst)
})

test('自主整理、手动整理与聊天写入并发时总调用不超过预算，同一批不提炼两次', async (t) => {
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
    s.call('organizeMemory', s.rows[0].chatId),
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

test('低频补漏按会话计数，机器人共用冷却时间，失败批次不会循环提炼', async (t) => {
  let clock = new Date().setHours(9, 0, 0, 0)
  t.mock.method(Date, 'now', () => clock)
  const s = await setup(t, { answer: () => { throw Error('模型暂不可用') } })
  await s.call('catchUp')
  assert.equal(s.calls.length, 0)
  s.rows.push(...chatRows(['30000001'], 30))
  s.cfg.memory.reviewFallback = false
  await s.call('catchUp')
  assert.equal(s.calls.length, 0)
  s.cfg.memory.reviewFallback = true
  await Promise.all([s.call('catchUp'), s.call('catchUp')])
  assert.equal(extractCalls(s.calls).length, 1)
  assert.equal(s.main.snapshot().extractBatches.count, 1)
  s.rows.push(...chatRows(['30000002'], 30))
  await s.call('catchUp')
  assert.equal(extractCalls(s.calls).length, 1)
  clock += 6 * 3600_000
  await s.call('catchUp')
  assert.deepEqual(extractCalls(s.calls).map(c => speakerOf(c.text)), ['30000001', '30000002'])
  clock += 6 * 3600_000
  await s.call('catchUp')
  assert.equal(extractCalls(s.calls).length, 2)
})

test('主动整理已处理的发言不补漏，补漏与主动整理共用每日批次', async (t) => {
  const s = await setup(t, { budget: 1 })
  s.rows.push(...chatRows(['30000001', '30000002'], 30))
  await s.call('catchUp')
  await s.call('organizeMemory', 'private:30000002#qq/adapter-onebot')
  assert.equal(extractCalls(s.calls).length, 1)
  assert.equal(s.main.snapshot().lastConsolidate.fallback, true)
})
