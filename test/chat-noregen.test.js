// 群印象再生：noRegen 标记存在时，consolidate 不写回群印象。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createMemoryStore } from '../src/features/memory.js'
import { readMemoryState } from './helpers/memory-state.js'

const OWNER = '10000001', A = '30000001', B = '30000002'
const log = { info() {}, warn() {}, debug() {} }
const GID = 'group:777'
const dayKey = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

function setup(t, noRegen) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-chat-noregen-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const now = Date.now()
  const rows = [
    { uid: A, who: '甲', text: '今天游戏打折', chatId: GID, t: now - 3000 },
    { uid: B, who: '乙', text: '我也看到了', chatId: GID, t: now - 2000 },
  ]
  const initial = {
    rev: 1,
    items: [],
    chats: noRegen
      ? { [GID]: { vibe: '', topics: '', impression: '', noRegen: true, updatedAt: now } }
      : {},
  }
  writeFileSync(join(dir, 'memories.json'), JSON.stringify(initial))
  const cfg = normalize({ ownerQQ: OWNER, ownerName: '主人', allow: { private: [A, B] }, model: { provider: 'p', model: 'm' }, memory: { keepChatlogDays: -1, chatImpression: true, groupExtraction: { '777': 'all' } } })
  const dsh = { get: () => null, llm: { async *stream({ system }) {
    const extracting = String(system).includes('整理长期记忆')
    yield { type: 'text-delta', text: extracting
      ? JSON.stringify({ facts: [], chat: { vibe: '热闹慈善', topics: '打折', impression: '大家爱聊折扣' } })
      : '{"insights":[],"style":[]}' }
    yield { type: 'finish', reason: { kind: 'completed' } }
  } } }
  const hub = {
    chatLogDays: () => [...new Set(rows.map((r) => dayKey(r.t)))],
    chatLogOf: (day) => rows.filter((r) => dayKey(r.t) === day),
    groupNames: new Map(), speakersOf: () => [], memoryResetAt: () => 0,
  }
  const make = () => createMemoryStore({ getConfig: () => cfg, dsh, hub, log })
  const state = () => readMemoryState(dir)
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  return { make, state }
}

for (const noRegen of [false, true])
  test(`noRegen=${noRegen} 时 consolidate 后群印象${noRegen ? '不' : '会'}写入`, async (t) => {
    const s = setup(t, noRegen)
    const mem = s.make()
    const r = await mem.consolidate({ includeToday: true })
    assert.equal(r.ok, true)
    const chat = s.state().chats?.[GID] || {}
    if (noRegen) {
      assert.equal(chat.vibe, '', '标记不再生的群，vibe 不写回')
      assert.equal(chat.impression, '', '标记不再生的群，impression 不写回')
    } else {
      assert.equal(chat.vibe, '热闹慈善', '没标记的群正常生成印象')
    }
  })
