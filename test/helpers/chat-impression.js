import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { readMemoryState } from '../helpers/memory-state.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'

const OWNER = '10000001'
const A = '30000001'
const B = '30000002'
const C = '30000003'
export const GID = 'group:777#qq/adapter-onebot'
const log = { info() {}, warn() {}, debug() {} }
const dayKey = (at) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function setup(t, { autoUpdate, extras = false, onRequest, global = true } = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-chat-noregen-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const now = Date.now()
  const rows = [
    { uid: A, who: '甲', text: '今天游戏打折', chatId: GID, t: now - 3000 },
    { uid: B, who: '乙', text: '我也看到了', chatId: GID, t: now - 2000 },
    { uid: C, who: '丙', text: '真划算', chatId: GID, t: now - 1000 },
  ].map((r) => ({ ...r, selfId: 'adapter-onebot' }))
  const initial = {
    rev: 1,
    items: [],
    chats: {
      [GID]: { vibe: '热闹', topics: '画画', impression: '很友好', autoUpdate, updatedAt: now },
    },
  }
  if (extras) {
    initial.insights = { [GID]: [{ id: 'i1', text: '先接梗', at: now }] }
    initial.styles = { [GID]: ['说话短'] }
    initial.insightNames = { [GID]: '绘画群' }
  }
  writeFileSync(join(dir, 'memories.json'), JSON.stringify(initial))
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    inboundAccess: { privateUsers: [A, B, C].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })) },
    model: { provider: 'p', model: 'm' },
    memory: { keepChatlogDays: -1, chatImpression: global },
  })
  const requests = []
  const dsh = {
    get: () => null,
    llm: {
      async *stream(request) {
        requests.push(JSON.stringify(request))
        await onRequest?.(requests.length)
        yield { type: 'text-delta', text: JSON.stringify({
          facts: [],
          insights: ['别打断讨论'],
          style: ['短句'],
          chat: { vibe: '轻松', topics: '打折', impression: '大家爱聊折扣' },
        }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const hub = {
    chatLogDays: () => [...new Set(rows.map((r) => dayKey(r.t)))],
    chatLogOf: (day) => rows.filter((r) => dayKey(r.t) === day),
    groupNames: new Map([['777', '游戏群']]),
    speakersOf: () => [],
    memoryResetAt: () => 0,
  }
  const make = () => createMemoryStore({ getConfig: () => cfg, dsh, hub, log })
  const state = () => readMemoryState(dir)
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return { make, state, requests }
}
