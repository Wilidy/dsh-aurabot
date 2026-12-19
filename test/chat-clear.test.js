// 群印象清空：clearAll 清全四处，noRegen 留标记挡再生。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createMemoryStore } from '../src/features/memory.js'
import { readMemoryState } from './helpers/memory-state.js'

const OWNER = '10000001'
const log = { info() {}, warn() {}, debug() {} }
const GID = 'group:777'

function setup(t, withExtras = true) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-chat-clear-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const now = Date.now()
  const initial = {
    rev: 1,
    items: [],
    chats: { [GID]: { vibe: '热闹', topics: '画画', impression: '很友好', updatedAt: now - 300 } },
  }
  if (withExtras) {
    initial.insights = { [GID]: [{ id: 'i1', text: '先接梗', at: now }] }
    initial.styles = { [GID]: ['说话短'] }
    initial.insightNames = { [GID]: '绘画群' }
  }
  writeFileSync(join(dir, 'memories.json'), JSON.stringify(initial))
  const cfg = normalize({ ownerQQ: OWNER, memory: { dailyConsolidate: false } })
  const hub = { groupNames: new Map(), chatLogDays: () => [], chatLogOf: () => [] }
  const make = () => createMemoryStore({ getConfig: () => cfg, hub, log })
  const state = () => readMemoryState(dir)
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  return { make, state }
}

test('clearAll 连相处经验/说话习惯/群名一起清；普通保存只动三字段', (t) => {
  const s = setup(t)
  const mem = s.make()
  assert.equal(mem.saveChat(GID, { vibe: '新气氛' }).ok, true)
  let st = s.state()
  assert.equal(st.chats[GID].vibe, '新气氛')
  assert.equal(st.insights[GID].length, 1, '普通保存不动相处经验')
  assert.deepEqual(st.styles[GID], ['说话短'], '普通保存不动说话习惯')

  const r = mem.saveChat(GID, { clearAll: true })
  assert.equal(r.ok, true)
  assert.match(r.message, /已清空/)
  st = s.state()
  assert.equal(st.chats[GID].vibe, '')
  assert.equal(st.chats[GID].topics, '')
  assert.equal(st.chats[GID].impression, '')
  assert.equal(st.insights[GID], undefined, '相处经验被删')
  assert.equal(st.styles[GID], undefined, '说话习惯被删')
  assert.equal(st.insightNames[GID], undefined, '群名被删')
  const row = mem.chats().find((c) => c.chatId === GID)
  if (row) {
    assert.equal(row.vibe, '')
    assert.deepEqual(row.insights, [])
    assert.deepEqual(row.styles, [])
  }
})

test('clearAll + noRegen 留标记，后续编辑不丢，重复清空可取消', (t) => {
  const s = setup(t)
  const mem = s.make()
  const r = mem.saveChat(GID, { clearAll: true, noRegen: true })
  assert.match(r.message, /不再自动/)
  assert.equal(s.state().chats[GID].noRegen, true)
  mem.saveChat(GID, { vibe: '手动加的' })
  assert.equal(s.state().chats[GID].noRegen, true, '后续普通编辑保留标记')
  mem.saveChat(GID, { clearAll: true })
  assert.equal(s.state().chats[GID].noRegen, undefined, '不带noRegen的清空取消标记')
})

test('无 extras 时 clearAll 不报错', (t) => {
  const s = setup(t, false)
  const mem = s.make()
  assert.equal(mem.saveChat(GID, { clearAll: true, noRegen: true }).ok, true)
  assert.equal(s.state().chats[GID].noRegen, true)
})
