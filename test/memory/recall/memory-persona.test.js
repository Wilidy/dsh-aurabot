import { registerCompressionTests } from './memory-persona-compression.cases.js'
import { tempV2Dir } from '../../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readMemoryState, writeMemoryState } from '../../helpers/memory-state.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../../src/core/config/index.ts'
import { createMemoryStore } from '../../helpers/memory-engine.js'
import { cleanupDir } from '../../helpers/cleanup.js'

const OWNER = '10000001'
const A = '30000001'
const B = '30000002'
const C = '30000003'
const DAY = 86400_000
const log = { info() {}, warn() {}, debug() {} }
const dayKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const privateChat = (qq) => ({
  kind: 'private',
  userId: qq,
  chatId: `private:${qq}#qq/adapter-onebot`,
})
const groupChat = (id) => ({ kind: 'group', groupId: id, chatId: `group:${id}#qq/adapter-onebot` })
const row = (chatId, uid, text, t = Date.now() - DAY) => ({
  chatId,
  uid,
  who: uid === OWNER ? '主人' : `用户${uid}`,
  text,
  t,
  interaction: [uid],
})

function setup(t, answer = () => '[]', memory = {}, fetchImpl) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-persona-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const logs = new Map()
  const calls = []
  let speakers = []
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    model: { provider: 'p', model: 'm' },
    memory: { keepChatlogDays: 0, keepChatlogSet: true, ...memory },
  })
  const hub = {
    chatLogDays: () => [...logs.keys()].sort(),
    chatLogOf: (day) => logs.get(day) || [],
    deleteChatLog: (day) => logs.delete(day),
    speakersOf: () => speakers,
  }
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        const text = messages[0].content[0].text
        calls.push({ system, text })
        const response = await answer({ system, text, calls })
        if (response instanceof Error) throw response
        yield { type: 'text-delta', text: response || '[]' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const make = (options = {}) => createMemoryStore({ dsh, getConfig: () => cfg, hub, log, fetchImpl, ...options })
  const state = () => readMemoryState(dir)
  const put = (s) => writeMemoryState(dir, s)
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return {
    cfg,
    calls,
    logs,
    hub,
    make,
    state,
    put,
    speakers: (v) => {
      speakers = v
    },
  }
}

const isExtract = (system) => system.includes('整理长期记忆')
const isGist = (system) => system.includes('整理自己的记忆')
const reflect = '{"insights":[],"style":[]}'

registerCompressionTests({ A, B, OWNER, C, setup, isExtract, reflect, dayKey, row, groupChat, privateChat, isGist, DAY })

test('分档事实先压缩再删除，永久档和旧格式按原有规则处理', async (t) => {
  const s = setup(
    t,
    ({ system }) => (isGist(system) ? JSON.stringify({ text: '我记得朋友喜欢红茶' }) : reflect),
    { gistEnabled: false },
  )
  const now = Date.now()
  s.put({
    items: [
      {
        id: 'tier1',
        text: '朋友喜欢红茶',
        about: A,
        chatId: `private:${A}#qq/adapter-onebot`,
        source: 'auto',
        tier: 1,
        at: now - 8 * DAY,
        saidAt: now - 8 * DAY,
      },
      {
        id: 'forever',
        text: '朋友很珍惜承诺',
        about: A,
        chatId: `private:${A}#qq/adapter-onebot`,
        source: 'auto',
        tier: 0,
        at: now - 500 * DAY,
      },
      {
        id: 'legacy',
        text: '很久以前的一条小事',
        about: A,
        source: 'auto',
        importance: 0.4,
        at: now - 500 * DAY,
      },
    ],
  })
  const mem = s.make()
  await mem.consolidate()
  assert.ok(s.state().items.some((m) => m.id === 'tier1'))
  assert.ok(s.state().items.some((m) => m.id === 'forever'))
  assert.ok(!s.state().items.some((m) => m.id === 'legacy'))
  s.cfg.memory.gistEnabled = true
  await mem.consolidate()
  assert.ok(!s.state().items.some((m) => m.id === 'tier1'))
  assert.ok(s.state().items.some((m) => m.id === 'forever'))
  assert.equal(s.state().gists[0].level, 1)
  assert.match(mem.recallHint(privateChat(A), '朋友喜欢红茶'), /朋友喜欢红茶/)
})

test('旧梗概压成感受与结论，印象到期后清除；失败时保留旧梗概', async (t) => {
  let fail = true
  const s = setup(t, ({ system }) =>
    isGist(system) ? (fail ? new Error('离线') : JSON.stringify({ text: '主人爱我' })) : reflect,
  )
  const now = Date.now()
  s.put({
    items: [],
    gists: [
      {
        id: 'old',
        kind: 'gist',
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        about: OWNER,
        scope: '',
        level: 1,
        text: '主人知道我喜欢吃大米饭，给我买了大米饭',
        at: now - 181 * DAY,
        saidAt: now - 181 * DAY,
      },
      {
        id: 'expired',
        kind: 'gist',
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        about: OWNER,
        scope: '',
        level: 2,
        text: '我很开心',
        at: now - 366 * DAY,
        saidAt: now - 600 * DAY,
      },
    ],
  })
  const mem = s.make()
  await mem.consolidate()
  assert.ok(s.state().gists.some((g) => g.id === 'old'))
  fail = false
  await mem.consolidate()
  assert.deepEqual(
    s.state().gists.map((g) => g.text),
    ['主人爱我'],
  )
  assert.equal(s.state().gists[0].level, 2)
  const prompt = s.calls.find((x) => isGist(x.system)).system
  assert.match(prompt, /对方做事细心/)
  assert.match(prompt, /这个群关注游戏技术/)
  assert.doesNotMatch(prompt, /大米饭|性压抑/)
  assert.match(prompt, /不写事情经过/)
  assert.match(mem.recallHint(privateChat(OWNER), '主人爱我'), /主人爱我/)
})

test('触发式自动回忆不影响常驻画像和主动查记忆', (t) => {
  const s = setup(t, () => '[]', { recallMode: 'trigger', recallTriggers: ['上次', '以前'] })
  s.cfg.inboundAccess.privateUsers = [{ platform: 'qq', botId: 'adapter-onebot', id: A }]
  const mem = s.make()
  mem.setProfile(A, '朋友喜欢画画')
  mem.add({
    text: '朋友喜欢喝红茶',
    about: A,
    chatId: `private:${A}#qq/adapter-onebot`,
    source: 'tool',
  })
  assert.match(mem.contextFor(privateChat(A)), /朋友喜欢画画/)
  assert.equal(mem.recallHint(privateChat(A), '朋友喜欢喝红茶'), '')
  assert.match(mem.recallHint(privateChat(A), '上次朋友喜欢喝红茶'), /朋友喜欢喝红茶/)
  assert.equal(
    mem.recall('朋友喜欢喝红茶', {
      where: `private:${A}#qq/adapter-onebot`,
      about: A,
      onlyAbout: A,
      requireAbout: true,
    }).length,
    1,
  )
})

test('永久档的事实不进记忆压缩', async () => {
  const { compressionClusters } = await import('../../helpers/memory-engine.js')
  const old = Date.now() - 30 * 86400_000
  const items = [1, 2, 3, 4, 5, 6].map((i) => ({
    id: String(i),
    text: `事 ${i}`,
    source: 'auto',
    chatId: 'group:9#qq/adapter-onebot',
    about: '5',
    at: old,
    tier: 0,
  }))
  assert.equal(compressionClusters(items, { afterDays: 14, minItems: 3 }).length, 0)
  const free = items.map((m) => ({ ...m, tier: 2 }))
  assert.equal(compressionClusters(free, { afterDays: 14, minItems: 3 }).length, 1)
})

test('批量提炼生日仅接收本人明确自述，群印象需要多人交流', async (t) => {
  const result = JSON.stringify({ facts: [], chat: { topics: '动漫' } })
  const s = setup(t, ({ system }) => (isExtract(system) ? result : reflect))
  const room = 'group:777#qq/adapter-onebot'
  s.logs.set(dayKey(), [
    row(room, A, '我的生日是2月29号'),
    row(room, B, '我的生日是2月30号'),
    row(room, C, '我朋友的生日是3月3日'),
    row('group:888#qq/adapter-onebot', A, '大家好'),
  ])
  const mem = s.make()
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  const data = s.state()
  assert.equal(data.profiles[A].birthday, '02-29')
  assert.equal(data.profiles[B]?.birthday, undefined)
  assert.equal(data.profiles[C]?.birthday, undefined)
  assert.equal(data.chats[room]?.topics, '动漫')
  assert.equal(data.chats['group:888#qq/adapter-onebot']?.topics, undefined)
  s.speakers([A])
  assert.match(mem.contextFor(groupChat('777'), 'session'), /生日：02-29/)
  assert.doesNotMatch(mem.contextFor(groupChat('888'), 'session'), /生日：02-29/)
  assert.equal(mem.savePersonaPerson(A, { birthday: '13-01' }).ok, false)
  assert.equal(mem.savePersonaPerson(A, { birthday: '5月1日' }).ok, true)
  assert.equal(s.state().profiles[A].birthday, '05-01')
})

test('生日支持中文月日和当日自述，排除引语、否定和无效日期', async () => {
  const { disclosedBirthday } = await import('../../../packages/modules/memory/engine/birthday.ts')
  const at = new Date(2024, 1, 29, 15).getTime()
  assert.equal(disclosedBirthday('我生日在十一月二十四号', at), '11-24')
  assert.equal(disclosedBirthday('我的生日是2003年十月五日', at), '10-05')
  assert.equal(disclosedBirthday('今天是我生日！', at), '02-29')
  for (const text of [
    '我生日是3月32日',
    '“我生日是六月六日”',
    '我生日不是今天',
    '我生日是农历八月初一',
    '我的生日是几月几号？',
    '我的生日是十一月十六日，不要记',
  ])
    assert.equal(disclosedBirthday(text, at), '')
})

test('群规律提炼只关联本群同人相近时段，单个账号的多日播报也可更新印象', async t => {
  const s = setup(t, ({ system, text }) => {
    if (!isExtract(system)) return reflect
    if (!text.includes('本群近期重复活动线索')) return JSON.stringify({ facts: [] })
    assert.match(system, /群友找抽卡机器人/)
    return JSON.stringify({ facts: [], chat: { impression: '晚上九点常有群词云', vibe: '不要覆盖' },
      people: [{ qq: A, automated: true, persona: { speaker: A, text: '晚间发群词云' } }, { qq: B, automated: true }] })
  }, { keepChatlogDays: 14 })
  const at = new Date()
  at.setHours(21, 0, 0, 0)
  const room = groupChat('777').chatId
  const other = groupChat('778').chatId
  for (let n = 4; n >= 2; n--) {
    const t = at.getTime() - n * DAY
    s.logs.set(dayKey(new Date(t)), [
      row(room, A, '今天的群词云', t),
      row(other, n === 2 ? A : B, '今天的群词云', t),
    ])
  }
  const inferred = []
  const mem = s.make({ inferBot: async (scope, id) => inferred.push([scope, id]) })
  assert.equal((await mem.consolidate({ includeToday: true })).ok, true)
  assert.deepEqual(inferred, [[{ platform: 'qq', botId: 'adapter-onebot' }, A]])
  const data = s.state()
  assert.equal(data.chats[room].impression, '晚上九点常有群词云')
  assert.equal(data.chats[room].vibe, '')
  assert.equal(data.chats[other], undefined)
  assert.equal(data.profiles[A].persona, '晚间发群词云')
})
