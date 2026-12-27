import { tempV2Dir } from '../helpers/v2-data.js'
import { testDatabase } from '../helpers/database.js'
import { test, beforeEach, afterEach } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as u from '../../src/core/llm/usage/usage.ts'
let storage
let dir
const now = Date.now()
const sample = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 800, cacheWriteTokens: 100 }
const report = () => u.usageReport({ range: 'all', now: now + 10000 })
beforeEach(async (t) => {
  storage = await testDatabase(t)
  dir = tempV2Dir(join(tmpdir(), 'aurabot-usage-'))
  process.env.AURABOT_DATA_DIR = dir
  u.initUsage(() => storage)
})
afterEach(async () => {
  await u.closeUsage()
  delete process.env.AURABOT_DATA_DIR
  cleanupDir(dir)
})
test('四类 Token 不重叠相加；命中率按输入总量加权，不平均每轮百分比', async () => {
  u.recordUsage({ chat: 'group:1#qq/adapter-onebot', usage: sample, at: now })
  u.recordUsage({
    chat: 'group:1#qq/adapter-onebot',
    usage: { inputTokens: 1000, outputTokens: 20 },
    at: now,
  })
  const r = (await report()).current
  assert.equal(r.totalTokens, 2030)
  assert.equal(r.cacheHitRate, 0.4)
  assert.equal(r.cacheWriteTokens, 100)
  assert.equal(r.byChat[0].totalTokens, 2030)
  assert(!Object.hasOwn(r, 'cost'))
})
test('逐日汇总按北京日期分组、日期升序，合计与区间一致', async () => {
  const day = 24 * 3600 * 1000
  u.recordUsage({ chat: 'group:1', usage: { inputTokens: 10 }, at: now - day })
  u.recordUsage({ chat: 'group:1', usage: { inputTokens: 5, outputTokens: 5 }, at: now })
  u.recordUsage({ chat: 'group:2', usage: { outputTokens: 7 }, at: now })
  const r = (await report()).current
  assert.deepEqual(
    r.byDay.map((x) => x.key),
    [
      ...new Set(
        [now - day, now].map((t) => new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10)),
      ),
    ],
  )
  assert.equal(
    r.byDay.reduce((sum, x) => sum + x.totalTokens, 0),
    r.totalTokens,
  )
  assert.equal(r.byDay.at(-1).totalTokens, 17)
})
test('纯缓存用量不丢失；错误数值不会污染统计', async () => {
  u.recordUsage({ usage: { cacheReadTokens: 80 }, at: now })
  u.recordUsage({ usage: { cacheWriteTokens: 20 }, at: now })
  u.recordUsage({ usage: { inputTokens: -1, outputTokens: Infinity }, at: now })
  assert.equal((await report()).current.totalTokens, 100)
  assert.equal((await report()).current.runs, 2)
  assert.equal((await report()).current.cacheHitRate, 0.8)
})
test('全部对话展示，不再截断前12；后台未归属量不丢失', async () => {
  for (let i = 0; i < 25; i++) u.recordUsage({ chat: 'group:' + i, usage: sample, at: now })
  u.recordUsage({ module: '记忆', usage: sample, at: now })
  const r = (await report()).current
  assert.equal(r.byChat.length, 25)
  assert.equal(
    r.byChat.reduce((n, x) => n + x.totalTokens, 0) + r.background.totalTokens,
    r.totalTokens,
  )
})
test('settlement替换、重试累计、失败流用量、压缩和重复事件；重启后仍去重', async () => {
  const e = (seq, type, data) =>
    u.recordSessionUsage('s', 'group:1#qq/adapter-onebot', { seq, type, time: now + seq, data })
  e(0, 'model/selection', { model: 'm', provider: 'p' })
  e(1, 'assistant/attempt', {
    turn: 1,
    step: 0,
    stream: {
      chunks: [
        { type: 'usage', usage: { inputTokens: 3 } },
        { type: 'usage', usage: sample },
      ],
    },
  })
  e(2, 'assistant/message', { turn: 1, step: 0, usage: { inputTokens: 20 } })
  assert.equal((await report()).current.totalTokens, 20)
  assert.equal((await report()).current.runs, 1)
  e(3, 'llm/retry-started', { turn: 1, step: 0 })
  e(4, 'assistant/message', { turn: 1, step: 0, usage: sample })
  e(5, 'compaction/summary', { usage: { inputTokens: 30 }, model: 'c', provider: 'p' })
  e(5, 'compaction/summary', { usage: { inputTokens: 30 } })
  assert.equal((await report()).current.totalTokens, 1060)
  assert.equal((await report()).current.runs, 3)
  await u.closeUsage()
  u.initUsage(() => storage)
  e(4, 'assistant/message', { turn: 1, step: 0, usage: sample })
  assert.equal((await report()).current.totalTokens, 1060)
  e(6, 'assistant/message', { turn: 1, step: 0, usage: { inputTokens: 40 } })
  assert.equal((await report()).current.totalTokens, 90)
  assert.ok((await report()).current.byModel.some((x) => x.key === 'p / m'))
})
test('旧累计数据保留总量和调用数，不把平均数当总量', async () => {
  await u.closeUsage()
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now)
  writeFileSync(
    join(dir, 'usage.json'),
    JSON.stringify({ days: { [day]: { 聊天: { in: 1000, out: 200, hit: 800, calls: 10 } } } }),
  )
  u.initUsage(() => storage)
  const r = (await report()).current
  assert.equal(r.runs, 10)
  assert.equal(r.totalTokens, 2000)
  assert(!Object.hasOwn(r, 'cost'))
})
test('北京时间跨天范围与90天保留；空结果不冒充零费用', async () => {
  const start = Date.parse(
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now) + 'T00:00:00+08:00',
  )
  u.recordUsage({ usage: sample, at: start - 1, module: 'old' })
  u.recordUsage({ usage: sample, at: start, module: 'new' })
  u.recordUsage({ usage: sample, at: now - 91 * 86400000 })
  const r = await report()
  assert.equal(r.ranges.today.runs, 1)
  assert.equal(r.ranges.yesterday.runs, 1)
  assert.deepEqual(r.ranges.today.byModule.map(row => row.key), ['new'])
  assert.deepEqual(r.ranges.yesterday.byModule.map(row => row.key), ['old'])
  assert.equal(r.ranges.all.runs, 2)
  assert.equal((await u.usageReport({ range: 'invalid' })).range, '7')
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now)
  assert.equal((await u.usageReport({ range: 'custom', from: day, to: day })).current.runs, 1)
  await assert.rejects(
    () => u.usageReport({ range: 'custom', from: day, to: '2026-02-30' }),
    RangeError,
  )
})

test('同一次调用的最终零值可以更正先前的正值', async () => {
  const event = (seq, usage) => ({
    seq,
    time: now,
    type: 'assistant/message',
    data: { turn: 1, step: 0, usage },
  })
  u.recordSessionUsage('s', 'private:1#qq/adapter-onebot', event(1, sample))
  u.recordSessionUsage(
    's',
    'private:1#qq/adapter-onebot',
    event(2, { inputTokens: 0, outputTokens: 0 }),
  )
  assert.equal((await report()).current.totalTokens, 0)
  assert.equal((await report()).current.runs, 1)
  assert.equal((await report()).current.cacheHitRate, null)
})

test('记忆明细是合计的子集，不从旧的后台记录猜任务名', async () => {
  u.recordUsage({ module: '其他后台任务', usage: { inputTokens: 100 } })
  u.recordUsage({ module: '记忆', usage: { inputTokens: 30 } })
  u.recordRetrievalUsage('生成记忆向量', 'embed', { prompt_tokens: 20, total_tokens: 20 })
  for (const receipt of [null, {}, { prompt_tokens: -2 }, { total_tokens: '20' }])
    u.recordRetrievalUsage('生成记忆向量', 'embed', receipt)
  await u.closeUsage()
  u.initUsage(() => storage)
  const r = (await report()).current
  assert.deepEqual(
    r.byMemoryTask.map((x) => [x.key, x.totalTokens]),
    [
      ['未细分', 30],
      ['生成记忆向量', 20],
    ],
  )
  assert.equal(r.totalTokens, 150)
  assert.equal(r.runs, 3)
})

test('插件内按会话、模型、任务和输入输出分别对账，跨账号同号群与旧数据分开', async () => {
  const first = 'group:42#qq/a'
  const second = 'group:42#qq/b'
  const add = (chat, model, task, module = 'chat', at = now) =>
    u.recordUsage({ module, chat, provider: 'local', model, task, at, usage: sample,
      parts: { system: 2, tools: 5, speakers: 1, persona: 1, history: 0, other: 0 } })
  add(first, 'one', '对话')
  add(first, 'two', '对话')
  add(second, 'one', '')
  add('private:42#qq/a', 'one', '')
  add('', 'one', '')
  add(first, 'one', '提取', 'memory')
  add(first, 'one', '对话', 'chat', now - 86400000)
  const r = await u.usageReport({ now, nameOf: r => r.kind + r.botId })
  for (const [range, n] of [[r.current, 6], [r.ranges.today, 5], [r.ranges.yesterday, 1]]) {
    const source = range.byModule.find(row => row.moduleId === 'chat')
    assert.equal(source.totalTokens, n * 1010)
    assert.equal(source.details.parts.output, n * 10)
    assert.ok(source.details.parts.tools > 0)
    assert.equal(source.details.parts.definitions + source.details.parts.results, 0)
    assert.deepEqual(range.chatParts, source.details.parts)
    for (const [part, value] of Object.entries(range.chatParts))
      assert.equal(source.details.rooms.reduce((sum, room) => sum + room.parts[part], 0), value)
    for (const axis of ['rooms', 'models', 'tasks']) {
      const rows = source.details[axis]
      assert.equal(rows.reduce((sum, row) => sum + row.totalTokens, 0), source.totalTokens)
      assert.equal(rows.reduce((sum, row) => sum + row.runs, 0), source.runs)
    }
    assert.equal(Object.values(source.details.parts).reduce((a, b) => a + b), source.totalTokens)
  }
  const { rooms, models } = r.ranges.today.byModule[0].details
  assert.equal(rooms.length, 4)
  assert.equal(rooms[0].name, 'groupa')
  assert.equal(rooms[0].totalTokens, 2020)
  assert.equal(rooms.find(row => row.key === second).name, 'groupb')
  assert.equal(rooms.find(row => !row.key).totalTokens, 1010)
  assert.equal(models[0].key, 'local / one')
  assert.equal(models[0].runs, 4)
})
