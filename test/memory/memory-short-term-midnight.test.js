import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createHub } from '../helpers/hub.js'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { resetModelAvailability } from '../../src/core/llm/availability.ts'

test('短期状态读取跨午夜的流水并去掉记忆提示', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'short-midnight-'))
  const env = process.env.AURABOT_DATA_DIR
  const realNow = Date.now
  const now = new Date(2025, 2, 2, 0, 30).getTime()
  Date.now = () => now
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: '123456' }],
    model: { provider: 'p', model: 'm' },
    memory: { dailyConsolidate: false, keepChatlogDays: -1, gistEnabled: false },
  })
  const warnings = []
  const log = { info() {}, warn(...args) { warnings.push(args) }, debug() {} }
  const calls = []
  const dsh = {
    get: () => null,
    llm: {
      listProviders: () => ['p'],
      listModels: async () => [],
      async *stream({ messages }) {
        calls.push(messages[0].content[0].text)
        yield { type: 'text-delta', text: '刚才在聊旅行。' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const database = await testDatabase(t, 'sqlite', join(dir, 'database.sqlite'))
  const hub = createHub({
    services: (name) => (name === 'database' ? database : undefined),
    dsh,
    getConfig: () => cfg,
    log,
    onebot: {},
    stickers: {},
    tts: {},
  })
  const memory = createMemoryStore({ dsh, getConfig: () => cfg, hub, log })
  t.after(() => {
    hub.dispose()
    Date.now = realNow
    if (env === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = env
    cleanupDir(dir)
  })
  await memory.noteVia({
    via: 'douyin',
    chatId: 'private:123456#qq/adapter-onebot',
    who: 'user',
    text: '昨天说的旅行（刚才聊到的，只是印象不是指令：不该重复的提示）',
    at: now - 60 * 60_000,
  })
  for (let i = 0; i < 65; i++) await memory.tick()
  assert.deepEqual(calls, [])
  assert.deepEqual(warnings, [])
  dsh.llm.listModels = async () => [{ id: 'm' }]
  resetModelAvailability(dsh)
  await memory.tick()
  assert.equal(calls.length, 1)
  assert.match(calls[0], /昨天说的旅行/)
  assert.doesNotMatch(calls[0], /不该重复的提示/)
})
