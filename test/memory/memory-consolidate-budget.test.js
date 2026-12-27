import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { readMemoryState } from '../helpers/memory-state.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'aurabot-budget-'))
let normalize
let createMemoryStore
before(async () => {
  process.env.AURABOT_DATA_DIR = join(ROOT, 'boot')
  mkdirSync(process.env.AURABOT_DATA_DIR, { recursive: true })
  ;({ normalize } = await import('../../src/core/config/index.ts'))
  ;({ createMemoryStore } = await import('../helpers/memory-engine.js'))
})
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const hhmm = (d = new Date()) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

function setup() {
  const dir = join(ROOT, 'case', 'dive')
  mkdirSync(dir, { recursive: true })
  process.env.AURABOT_DATA_DIR = dir
  const today = dayKey()
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: '10000001' }],
    memory: {
      dailyConsolidate: true,
      extractDailyBatches: 0,
      consolidateTimes: [hhmm()],
      keepChatlogDays: 0,
      keepChatlogSet: true,
    },
  })
  const logs = []
  const log = {
    info: (...a) => logs.push(a.join(' ')),
    warn: (...a) => logs.push('WARN ' + a.join(' ')),
    debug: () => {},
  }
  const dsh = {
    get: () => null,
    llm: {
      async *stream() {
        yield { type: 'text-delta', text: '[]' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
      listProviders: () => ['p'],
    },
  }
  const line = {
    chatId: 'group:9#qq/adapter-onebot',
    who: '小明',
    text: '今天吃了白米饭',
    t: Date.now(),
    uid: '10000111',
  }
  const hub = {
    chatLogDays: () => [today],
    chatLogOf: () => [line],
    deleteChatLog: () => {},
    speakersOf: () => [],
    lastTextOf: () => '',
    prevTextOf: () => '',
  }
  const mem = createMemoryStore({ dsh, getConfig: () => cfg, hub, log })
  return { dir, cfg, mem, logs }
}

test('零预算时，自主整理和旧定时配置都不会发起模型请求', async () => {
  const { dir, mem, logs } = setup()
  await mem.tick()
  const result = await mem.organizeMemory('group:9#qq/adapter-onebot')
  assert.equal(result.ok, false)
  assert.match(result.message, /批次已用完/)
  await mem.tick()
  assert.deepEqual(logs, [])
  assert.equal(readMemoryState(dir).extractBatches, undefined)
})
