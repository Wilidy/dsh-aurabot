import { registerConsolidationTests } from './memory-consolidation.cases.js'
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let createMemoryStore
let normalize
const asked = []

const dsh = {
  get: () => null,
  llm: {
    async *stream({ system, messages }) {
      const text = messages[0].content[0].text
      asked.push({ system, text })
      let out = '[]'

      if (system.includes('整理长期记忆') && dsh.__truncateOnce) {
        dsh.__truncateOnce = false
        yield { type: 'text-delta', text: '{"facts":[{"op":"add","text":"被截断的记' }
        yield { type: 'finish', reason: { kind: 'completed' } }
        return
      }
      if (system.includes('整理长期记忆') && text.includes('戒辣')) {
        const id = (text.match(/#(\w+) [^\n]*喜欢吃辣/) || [])[1]
        out = JSON.stringify([
          { op: 'outdated', id, text: '小明戒辣了', about: '小明', importance: 0.6 },
        ])
      } else if (system.includes('整理自己的记忆')) out = '{"text":"我记得和对方聊过这些事情"}'
      else if (system.includes('人物小档案')) out = '小明是主人，最近戒辣了，爱钓鱼'
      else if (system.includes('整理长期记忆'))
        out = text.includes('看海')
          ? '[{"text":"阿花周末去看海了","about":"阿花","about_qq":"30000003","importance":0.5}]'
          : text.includes('辣')
            ? '[{"text":"小明喜欢吃辣","about":"小明","importance":0.6}]'
            : '[]'
      else if (system.includes('{"insights"'))
        out = '{"insights":["他喜欢被吐槽"],"style":["消息很短，常一句话分几条发","爱用 hhh"]}'
      else if (system.includes('自然会被带上')) out = '["偶尔用 hhh"]'
      else if (system.includes('旧档案'))
        out =
          '[{"text":"阿强喜欢钓鱼","about":"阿强","importance":0.7},{"text":"阿花周末去看海了","about":"阿花"}]'
      yield { type: 'text-delta', text: out }
      yield { type: 'finish', reason: { kind: 'completed' } }
    },
  },
}

const logs = new Map()
const hubState = { text: '', speakers: [] }
const hub = {
  chatLogDays: () => [...logs.keys()].sort(),
  chatLogOf: (day) => logs.get(day) || [],
  deleteChatLog: (day) => logs.delete(day),
  lastTextOf: () => hubState.text,
  speakersOf: () => hubState.speakers,
  prevTextOf: () => hubState.prev || '',
  groupNames: new Map([['777', '测试群']]),
}
const line = (text, who = '小明') => ({ chatId: 'private:10000001#qq/adapter-onebot', who, text })
const day = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

let cfg
let mem

before(async () => {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-mem-'))
  ;({ createMemoryStore } = await import('../helpers/memory-engine.js'))
  ;({ normalize } = await import('../../src/core/config/index.ts'))
  cfg = normalize({
    model: { provider: 'p', model: 'm' },
    owners: [{ platform: 'qq', userId: '10000001' }],
    ownerName: '主人',
    inboundAccess: {
      privateUsers: ['30000003'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
    memory: { keepChatlogDays: 0, keepChatlogSet: true },
  })
  mem = createMemoryStore({
    dsh,
    getConfig: () => cfg,
    accountSelfId: () => 'self',
    hub,
    log: { info() {}, warn() {}, debug() {} },
  })
})

registerConsolidationTests({ day, logs, line, asked, hubState }, {
  get normalize() { return normalize },
  get mem() { return mem }
})

const groupLog = (gid, who, text, t) => ({
  selfId: 'self',
  personaId: cfg.persona.current,
  chatId: `group:${gid}#qq/adapter-onebot`,
  who,
  text,
  t,
})

test('主人私聊群聊摘要：显式关闭，不会把群聊流水补进私聊', () => {
  logs.clear()
  logs.set(day(new Date()), [groupLog('777', '小明', '今晚开黑打本', Date.now() - 60_000)])
  cfg.owners = [{ platform: 'qq', userId: '10000001' }]
  cfg.memory.sharing = 'off'
  assert.equal(normalize({}).memory.sharing, 'owner', '仅主人私聊')
  assert.equal(normalize({}).memory.sharedLines, 24, '本地默认 24 行')
  const hint = mem.recallHint(
    { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
    '群里今晚在聊什么',
  )
  assert.doesNotMatch(hint, /群「测试群」/)
})

test('主人私聊群聊摘要：开启后只在主人问群相关时补最近群聊', () => {
  logs.clear()
  const t0 = Date.now()
  logs.set(day(new Date()), [
    groupLog('777', '小明', '今晚开黑打本', t0 - 60_000),
    groupLog('777', '阿花', '我晚点到', t0 - 30_000),
  ])
  cfg.owners = [{ platform: 'qq', userId: '10000001' }]
  cfg.memory.sharing = 'owner'
  cfg.inboundAccess.groups = [{ platform: 'qq', id: '777' }]

  cfg.memory.sharedLines = 12
  cfg.memory.sharedGroups = []
  const chat = { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' }
  const hint = mem.recallHint(chat, '群里今晚在聊什么')
  assert.match(hint, /群 777/)
  assert.match(hint, /小明：今晚开黑打本/)
  assert.match(hint, /不是主人发给你的消息/)
  assert.doesNotMatch(mem.recallHint(chat, '今天晚饭吃什么'), /群「测试群」/, '没提群就不补')
  assert.doesNotMatch(
    mem.recallHint(
      { kind: 'group', groupId: '777', chatId: 'group:777#qq/adapter-onebot' },
      '群里在聊什么',
    ),
    /群「测试群」/,
    '群聊里不补',
  )
  assert.doesNotMatch(
    mem.recallHint(
      { kind: 'private', userId: '30000003', chatId: 'private:30000003#qq/adapter-onebot' },
      '群里在聊什么',
    ),
    /群「测试群」/,
    '非主人不补',
  )
})

test('主人私聊群聊摘要：群白名单与每个群条数限制生效', () => {
  logs.clear()
  const t0 = Date.now()
  logs.set(day(new Date()), [
    groupLog('777', '小明', '777-1', t0 - 50_000),
    groupLog('777', '小明', '777-2', t0 - 40_000),
    groupLog('777', '小明', '777-3', t0 - 30_000),
    groupLog('888', '阿花', '888-1', t0 - 20_000),
  ])
  cfg.owners = [{ platform: 'qq', userId: '10000001' }]
  cfg.memory.sharing = 'owner'
  cfg.inboundAccess.groups = ['777', '888'].map((id) => ({ platform: 'qq', id }))

  cfg.memory.sharedLines = 2
  cfg.memory.sharedGroups = ['777']
  const hint = mem.recallHint(
    { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
    '群里在聊什么',
  )
  assert.match(hint, /777/)
  assert.doesNotMatch(hint, /777-1/, '每个群只取最后 2 条')
  assert.match(hint, /777-2/)
  assert.match(hint, /777-3/)
  assert.doesNotMatch(hint, /888-1/, '只取白名单里的群')
  cfg.memory.sharing = 'off'
  cfg.memory.sharedGroups = []
})

test('新的话：流水留着时，会话重置后也能从没提炼的原话里想起来，只看这个聊天', () => {
  const now = Date.now()
  const row = (chatId, text, who = '小明') => ({ t: now, chatId, who, text })
  const pad = Array.from({ length: 6 }, (_, i) =>
    row('private:10000001#qq/adapter-onebot', '闲聊' + i),
  )
  const today = logs.get(day(new Date())) || []
  const done = Array.from({ length: 300 }, () => row('group:8#qq/adapter-onebot', '已经提炼过的'))
  logs.set(day(new Date()), [
    ...done,
    row('private:10000001#qq/adapter-onebot', '我下周二要去成都出差'),
    row('group:7#qq/adapter-onebot', '成都火锅店关门了'),
    ...pad,
  ])
  const fresh = createMemoryStore({
    dsh,
    getConfig: () => cfg,
    hub,
    log: { info() {}, warn() {}, debug() {} },
  })
  const hint = fresh.recallHint(
    { kind: 'private', userId: '10000001', chatId: 'private:10000001#qq/adapter-onebot' },
    '成都出差带什么',
  )
  logs.set(day(new Date()), today)
  assert.match(hint, /下周二要去成都出差/)
  assert.match(hint, /只是记录/)
  assert.doesNotMatch(hint, /火锅店/)
})

test('提炼：带每句话的时间，说话时间进记忆，去重不改它', async () => {
  const yesterday = new Date(Date.now() - 86400000)
  yesterday.setHours(9, 30, 0, 0)
  logs.set(day(yesterday), [
    {
      t: yesterday.getTime(),
      chatId: 'private:10000001#qq/adapter-onebot',
      who: '主人',
      uid: '10000001',
      text: '今天看海去了',
    },
  ])
  for (const x of mem.list('')) if (/看海|戒辣/.test(x.text)) mem.remove(x.id)
  await mem.consolidate({ includeToday: false })
  const q = asked.filter((a) => a.system.includes('整理长期记忆')).at(-1)
  assert.match(q.text, /\[\d{2}-\d{2} 09:30\] 主人/)
  const m = mem.list('').find((x) => x.text.includes('看海'))
  mem.add({ text: m.text + '了', about: m.about, source: 'tool' })
  assert.equal(mem.list('').find((x) => x.id === m.id).saidAt, yesterday.getTime())
  mem.remove(m.id)
})

test('memory page: limit/offset 不重不漏，total/hasMore 正确', () => {
  const all = mem.list('')
  assert.ok(all.length >= 3, '前置数据够分页')
  const p1 = mem.page('', { limit: 2, offset: 0 })
  const p2 = mem.page('', { limit: 2, offset: 2 })
  assert.equal(p1.total, all.length)
  assert.equal(p1.items.length, 2)
  assert.equal(p1.hasMore, true)
  assert.deepEqual(
    [...p1.items, ...p2.items].map((x) => x.id),
    all.slice(0, 4).map((x) => x.id),
  )
  const last = mem.page('', { limit: 2, offset: all.length - 1 })
  assert.equal(last.items.length, 1)
  assert.equal(last.hasMore, false)
})

test('persona notes 分页：首屏最多 20，offset 能接着取', () => {
  const person = mem
    .personaOverview()
    .find((p) => mem.personaNotes(p.qq, { limit: 1, offset: 0 })?.total > 1)
  if (!person) return
  const first = mem.personaPerson(person.qq)
  assert.ok(first.notes.length <= 20)
  assert.equal(first.notesTotal, mem.personaNotes(person.qq, { limit: 100, offset: 0 }).total)
  const next = mem.personaNotes(person.qq, { limit: 1, offset: 1 })
  assert.equal(next.list.length, 1)
  assert.equal(next.total, first.notesTotal)
})

test('提炼：非空但截断时放宽预算重试一次（#346）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-346-'))
  const today = day(new Date())
  const localLogs = new Map([[today, [line('触发截断')]]])
  const localHub = {
    chatLogDays: () => [...localLogs.keys()],
    chatLogOf: (d) => localLogs.get(d) || [],
    deleteChatLog: (d) => localLogs.delete(d),
    lastTextOf: () => '',
    speakersOf: () => [],
    prevTextOf: () => '',
    groupNames: new Map(),
  }
  const store = createMemoryStore({
    dsh,
    getConfig: () =>
      normalize({
        model: { provider: 'p', model: 'm' },
        owners: [{ platform: 'qq', userId: '10000001' }],
        ownerName: '主人',
        inboundAccess: {
          privateUsers: ['30000003'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
        },
        memory: { keepChatlogDays: 0, keepChatlogSet: true },
      }),
    hub: localHub,
    log: { info() {}, warn() {}, debug() {} },
    directory: dir,
  })
  dsh.__truncateOnce = true
  const before = asked.filter((a) => a.system.includes('整理长期记忆')).length
  const r = await store.consolidate({ includeToday: true })
  assert.equal(r.ok, true, r.message)
  const calls = asked.filter((a) => a.system.includes('整理长期记忆')).length - before
  assert.equal(calls, 2, '第一次返回被截断的非空 JSON，应当再重试一次')
})
