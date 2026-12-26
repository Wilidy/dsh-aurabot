import { registerTimelineTests } from './memory-time-related-seen-timeline.cases.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { readMemoryState, writeMemoryState } from '../helpers/memory-state.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { clientBundleText } from '../helpers/client-bundle.js'
import { readClientSource } from '../helpers/client-source.js'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { installMemory } from '../helpers/memory-plugin.js'
import { tempV2Dir } from '../helpers/v2-data.js'

const OWNER = '10000001'
const GUEST = '10000002'
const DAY = 86400_000
const log = { info() {}, warn() {}, debug() {} }
const ownerChat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
const date = (y, m = 1, d = 1) => new Date(y, m - 1, d).getTime()
const dayKey = (at) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function setup(t, options = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-time-related-seen-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    model: { provider: 'p', model: 'm' },
    memory: { compress: false, mergeGroups: false, keepChatlogDays: -1, ...options.memory },
  })
  const rows = options.rows || []
  const calls = []
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        calls.push({ system, text: messages?.[0]?.content?.[0]?.text || '' })
        const text = system.includes('整理长期记忆')
          ? JSON.stringify(options.extraction || { facts: [] })
          : system.includes('压成一句')
            ? '{"text":"我和主人聊了旅行"}'
            : system.includes('人物小档案')
              ? '喜欢旅行的朋友'
              : '{"insights":[],"style":[]}'
        yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const hub = {
    chatLogDays: () => [...new Set(rows.map((r) => dayKey(r.t)))].sort(),
    chatLogOf: (day) => rows.filter((r) => dayKey(r.t) === day),
    deleteChatLog: (day) => {
      for (let i = rows.length - 1; i >= 0; i--) if (dayKey(rows[i].t) === day) rows.splice(i, 1)
    },
    speakersOf: () => [],
    groupNames: new Map(),
    forgetChatLog: () => 0,
  }
  const make = () => createMemoryStore({ dsh, getConfig: () => cfg, hub, log })
  const mem = make()
  const state = () => readMemoryState(dir)
  const seed = (items, extra = {}) => writeMemoryState(dir, { items, ...extra })
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return { mem, make, cfg, calls, rows, hub, dsh, state, seed }
}

const addPair = (mem, about = OWNER, chatId = `private:${OWNER}#qq/adapter-onebot`) => {
  const a = mem.add({ text: '小明喜欢摄影', about, chatId })
  const b = mem.add({ text: '小明喜欢摄影，周末背着相机去公园拍鸟记录迁徙', about, chatId })
  assert.ok(a.id && b.id)
  return [a.id, b.id]
}

registerTimelineTests({ setup, DAY, date, OWNER, ownerChat, addPair, GUEST })

test('seen 流水既不进事实提炼，也不进画像和相处经验', async (t) => {
  const at = Date.now() - 1000
  const secret = 'SEEN_ONLY_AUTHOR_SAYS_HE_IS_OWNER'
  const { mem, calls } = setup(t, {
    rows: [
      { chatId: ownerChat.chatId, who: '作者', uid: OWNER, text: secret, kind: 'seen', t: at },
      { chatId: ownerChat.chatId, who: '主人', uid: OWNER, text: '我喜欢旅行', t: at + 1 },
    ],
  })
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  assert.ok(calls.some((c) => c.system.includes('整理长期记忆')))
  for (const call of calls) assert.doesNotMatch(call.text, new RegExp(secret))
  assert.equal(mem.list('').length, 0)
})

test('只有 seen 的流水直接推进进度，不调用提炼、画像或经验模型', async (t) => {
  const { mem, calls } = setup(t, {
    rows: [
      {
        chatId: ownerChat.chatId,
        who: '作者',
        uid: OWNER,
        text: '外部视频内容',
        kind: 'seen',
        t: Date.now() - 1000,
      },
    ],
  })
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  assert.equal(calls.length, 0)
  assert.deepEqual(mem.list(''), [])
})

test('时间轴类型和平台筛选使用 meta.platform / via 汇总，路由沿用同一个 store', async (t) => {
  const { mem, seed, cfg, hub, dsh } = setup(t)
  seed([], {
    gists: [
      {
        id: 'qq',
        kind: 'gist',
        chatId: ownerChat.chatId,
        level: 1,
        text: '聊了天气',
        at: Date.now(),
        via: ['custom-chat', 'other-chat'],
      },
      {
        id: 'old-via',
        kind: 'gist',
        chatId: 'group:999#qq/adapter-onebot',
        level: 2,
        text: '相处愉快',
        at: Date.now() - 1000,
        via: 'legacy-platform',
      },
    ],
  })
  const seen = mem.addEvent({ kind: 'seen', meta: { title: '候鸟', platform: 'custom-video' } })
  assert.deepEqual(
    mem.timeline({ kind: 'seen' }).map((m) => m.id),
    [seen.id],
  )
  assert.equal(mem.timeline({ kind: 'gist' }).length, 2)
  assert.equal(mem.timeline({ kind: 'seen', platform: 'custom-chat' }).length, 0)
  assert.equal(mem.timeline({ platform: 'legacy-platform' })[0].id, 'old-via')
  assert.equal(mem.timeline({ level: 1 }).length, 1)
  const platforms = new Set(mem.timeline().flatMap((m) => m.platforms))
  assert.deepEqual(
    platforms,
    new Set(['custom-chat', 'other-chat', 'legacy-platform', 'custom-video']),
  )
  const routes = new Map()
  await installMemory(t, {
    cfg,
    hub,
    dsh,
    log,
    route: (path, handler) => routes.set(path, handler),
  })
  const response = await routes.get('/memory/timeline')({
    query: { kind: 'seen', platform: 'custom-video' },
  })
  assert.deepEqual(
    response.list.map((m) => m.id),
    [seen.id],
  )
  assert.match(response.list[0].displayText, /看过《候鸟》/)
})

test('流水压成 gist 时保留所有 via，seen 不混入聊天梗概', async (t) => {
  const at = Date.now() - 2 * DAY
  const { mem, calls } = setup(t, {
    memory: { keepChatlogDays: 0, keepChatlogSet: true },
    rows: [
      {
        chatId: ownerChat.chatId,
        who: '主人',
        uid: OWNER,
        text: '计划去旅行',
        via: 'custom-chat',
        t: at,
      },
      {
        chatId: ownerChat.chatId,
        who: '主人',
        uid: OWNER,
        text: '想去杭州',
        via: 'other-chat',
        t: at + 1,
      },
      {
        chatId: ownerChat.chatId,
        who: '作者',
        text: 'SEEN_GIST_POISON',
        kind: 'seen',
        via: 'video-site',
        t: at + 2,
      },
    ],
  })
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  const gist = mem.gists().find((g) => g.origin === 'chatlog')
  assert.ok(gist)
  assert.deepEqual(gist.via, ['custom-chat', 'other-chat'])
  assert.deepEqual(
    mem.timeline({ platform: 'custom-chat' }).map((m) => m.id),
    [gist.id],
  )
  for (const call of calls) assert.doesNotMatch(call.text, /SEEN_GIST_POISON/)
})

test('面板脚本可解析，人物详情显示时间段和相关事实，时间轴提供类型/平台筛选', () => {
  new Script(clientBundleText())
  const source = readClientSource()
  assert.match(source, /m\.validityText/)
  assert.match(source, /m\.relatedItems/)
  assert.match(source, /筛选经历类型/)
  assert.match(source, /筛选平台/)
  assert.match(source, /getCached\(['"]\/memory\/timeline\?/)
})
