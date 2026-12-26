import { registerDeletionTests } from './person-delete-forget-deletion.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { testDatabase } from '../helpers/database.js'
import { test } from 'node:test'
import { cleanupDir } from '../helpers/cleanup.js'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { createHub } from '../helpers/hub.js'
import { apply } from '../../packages/modules/memory/index.ts'
import { readMemoryState, writeMemoryState } from '../helpers/memory-state.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { readClientSource } from '../helpers/client-source.js'

const OWNER = '10000001',
  A = '30000001',
  B = '30000002',
  BOT = '20000001'
const log = { info() {}, warn() {}, debug() {}, error() {} }
const day = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const privateChat = (qq) => ({
  kind: 'private',
  userId: qq,
  chatId: `private:${qq}#qq/adapter-onebot`,
})
const row = (uid, extra = {}) => ({
  t: Date.now() - 600_000,
  chatId: 'group:777#qq/adapter-onebot',
  uid,
  who: uid === A ? '阿甲' : '阿乙',
  text: '我喜欢画画',
  ...extra,
})
const extraction = (qq = A) => ({
  facts: [
    { text: '阿甲喜欢画画', about: '阿甲', about_qq: qq, speaker: qq, status: 'fact', tier: 2 },
  ],
  people: [{ qq, alias: { text: '画友', speaker: qq }, style: { text: '说话简短', speaker: qq } }],
})

function fixture(t, initial = { items: [] }) {
  const previous = process.env.AURABOT_DATA_DIR
  const dir = tempV2Dir(join(tmpdir(), 'person-delete-forget-'))
  process.env.AURABOT_DATA_DIR = dir
  writeFileSync(join(dir, 'memories.json'), JSON.stringify(initial))
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    inboundAccess: {
      groups: ['777'].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
      privateUsers: [A, B].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
    model: { provider: 'p', model: 'm' },
    memory: {
      dailyConsolidate: false,
      compress: false,
      gistEnabled: false,
      keepChatlogDays: 7,
      extractDailyBatches: 100,
    },
  })

  cfg.inboundAccess.privateUsers = []
  const rows = [],
    calls = [],
    friends = new Set()
  const model = { output: extraction(), beforeExtract: null }
  const hub = {
    chatLogDays: () => (rows.length ? [day()] : []),
    chatLogOf: () => rows,
    groupNames: new Map([['777', '画画群']]),
    speakersOf: () => [A, B],
    isFriend: (qq) => friends.has(String(qq)),
    refreshFriends: async () => {},
    logChat(chatId, who, text, uid = '', opts = {}) {
      rows.push(row(uid, { chatId, who, text, t: opts.at || Date.now(), ...opts }))
      return true
    },
    forgetChatLog(qq) {
      let marked = 0
      for (const r of rows)
        if (
          !r.forgottenAt &&
          (r.chatId === `private:${qq}#qq/adapter-onebot` || (r.who !== 'bot' && r.uid === qq))
        ) {
          r.forgottenAt = Date.now()
          marked++
        }
      return marked
    },
  }
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        calls.push({ system, text: messages?.[0]?.content?.[0]?.text || '' })
        let out
        if (system.includes('整理长期记忆')) {
          await model.beforeExtract?.()
          out = JSON.stringify(model.output)
        } else if (system.includes('相处')) out = '{"insights":["聊画画就好"],"style":["喜欢短句"]}'
        else if (system.includes('人物小档案')) out = '阿甲喜欢画画，是熟悉的画友'
        else if (system.includes('刚才和一个人')) out = '刚才在聊画画'
        else out = '[]'
        yield { type: 'text-delta', text: out }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const memory = createMemoryStore({ dsh, getConfig: () => cfg, hub, log })
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return {
    dir,
    cfg,
    hub,
    rows,
    calls,
    friends,
    model,
    memory,
    state: () => readMemoryState(dir),
    put: (s) => writeMemoryState(dir, s),
  }
}

function oldState() {
  const now = Date.now()
  return {
    items: [
      {
        id: 'a',
        text: '阿甲下周有面试',
        about: A,
        speaker: A,
        chatId: `private:${A}#qq/adapter-onebot`,
        at: now,
        tier: 3,
        related: ['b'],
        followUp: { at: now, tries: 1, question: '面试顺利吗' },
      },
      {
        id: 'b',
        text: '阿乙提到阿甲的名字，也想去画画',
        about: B,
        aboutName: '阿乙',
        speaker: B,
        at: now,
        related: ['a'],
        followUp: { at: now, tries: 0, question: '画画了吗' },
      },
    ],
    profiles: {
      [A]: {
        name: '阿甲',
        alias: '甲甲',
        text: '画画朋友',
        tags: ['讨厌', '朋友'],
        tagsBy: 'owner',
      },
      [B]: { text: '阿乙的档案' },
    },
    dirtyProfiles: { [A]: true, [B]: true },
    relations: [
      { id: 'ab', subj: '阿甲', subjQq: A, pred: '是朋友', obj: '阿乙', objQq: B },
      { id: 'alias', subj: '甲甲', pred: '是同学', obj: '别的人' },
      { id: 'other', subj: '阿乙', subjQq: B, pred: '是朋友', obj: '主人', objQq: OWNER },
    ],
    insights: {
      [privateChat(A).chatId]: [{ text: '耐心听阿甲说话' }],
      [privateChat(B).chatId]: [{ text: '和阿乙聊画画' }],
    },
    insightNames: { [privateChat(A).chatId]: '阿甲', [privateChat(B).chatId]: '阿乙' },
    styles: { [privateChat(A).chatId]: ['爱用叠字'], [privateChat(B).chatId]: ['爱用短句'] },
    shortTerm: {
      [privateChat(A).chatId]: { text: '聊面试', through: now },
      [privateChat(B).chatId]: { text: '聊画画', through: now },
    },
    gists: [
      {
        id: 'ga',
        kind: 'gist',
        about: A,
        chatId: `private:${A}#qq/adapter-onebot`,
        text: '聊面试',
      },
      { id: 'gb', kind: 'gist', about: B, text: '聊画画' },
    ],
    gistParts: { yesterday: { 'group:777#qq/adapter-onebot': { parts: ['阿甲聊过面试'] } } },
  }
}

registerDeletionTests({ fixture, oldState, row, A, B, privateChat, OWNER, log })

for (const evidence of ['at', 'reply', 'replied', 'friend', 'allow', 'private']) {
  test(`有交集才建画像：${evidence}`, async (t) => {
    const f = fixture(t)
    if (evidence === 'friend') f.friends.add(A)
    if (evidence === 'allow')
      f.cfg.inboundAccess.privateUsers = [{ platform: 'qq', botId: 'adapter-onebot', id: A }]
    f.rows.push(
      row(
        A,
        evidence === 'private'
          ? { chatId: `private:${A}#qq/adapter-onebot` }
          : ['at', 'reply'].includes(evidence)
            ? { interaction: [A] }
            : {},
      ),
    )
    if (evidence === 'replied')
      f.rows.push(row('', { who: 'bot', text: '你画得不错', interaction: [A] }))
    assert.equal(f.memory.isAcquainted(A), true)
    assert.equal((await f.memory.consolidate({ includeToday: true })).ok, true)
    assert.equal(f.state().profiles[A].alias, '画友')
    assert.ok(f.state().items.some((m) => m.about === A))
  })
}

test('profileOnlyAcquainted 默认开、可关闭，老画像和无互动字段的私聊流水兼容', async (t) => {
  assert.equal(normalize({}).memory.profileOnlyAcquainted, true)
  assert.equal(
    normalize({ memory: { profileOnlyAcquainted: false } }).memory.profileOnlyAcquainted,
    false,
  )
  const f = fixture(t, { items: [], profiles: { [B]: { text: '老朋友画像' } } })
  assert.equal(f.memory.remembers(B), true)
  assert.match(f.memory.contextFor(privateChat(B), ''), /老朋友画像/)
  f.rows.push(row(B, { chatId: `private:${B}#qq/adapter-onebot`, uid: undefined }))
  assert.equal(f.memory.isAcquainted(B), true)
  f.rows.push(row(A))
  f.cfg.memory.profileOnlyAcquainted = false
  await f.memory.consolidate({ includeToday: true })
  assert.equal(f.state().profiles[A].alias, '画友')
})

test('人物墙主人第一，互动多的朋友优先于刚路过的活跃群友，最近互动打破同次数平局', (t) => {
  const C = '30000003',
    D = '30000004'
  const f = fixture(t, {
    items: [],
    profiles: Object.fromEntries([OWNER, A, B, C, D].map((qq) => [qq, { text: qq }])),
  })
  const now = Date.now()
  for (let i = 0; i < 8; i++) f.rows.push(row(A, { interaction: [A], t: now - 86400_000 }))
  for (let i = 0; i < 100; i++) f.rows.push(row(B, { t: now }))
  f.rows.push(
    row(C, { interaction: [C], t: now - 86400_000 }),
    row(D, { interaction: [D], t: now - 1000 }),
  )
  assert.deepEqual(
    f.memory.personaOverview().map((p) => p.qq),
    [OWNER, A, D, C, B],
  )
  assert.equal(f.memory.personaOverview().find((p) => p.qq === A).interactions, 8)
})

test('真实 hub 在静默路径也记录 @ 和回复证据，QQ 好友使用同一判断，停止记忆不拦流水', async (t) => {
  const f = fixture(t)
  const fake = createFakeDsh({ brain: async () => '好' })
  f.cfg.stickers.enabled = false
  f.cfg.inboundAccess.groups.push({ platform: 'qq', botId: 'adapter-onebot', id: '777' })
  const db = await testDatabase(t)
  const hub = createHub({
    services: (name) => (name === 'database' ? db : undefined),
    dsh: fake.ctx,
    selfId: BOT,
    getConfig: () => f.cfg,
    log,
    isMuted: () => true,
    onebot: {
      connected: true,
      call: async (action) =>
        action === 'get_friend_list'
          ? [{ user_id: Number(B) }]
          : action === 'get_msg'
            ? {
                message_type: 'group',
                group_id: 777,
                message_id: 42,
                sender: { user_id: Number(BOT) },
                message: [],
              }
            : {},
    },
  })
  t.after(() => {
    hub.dispose()
    fake.dispose()
  })
  const memory = createMemoryStore({ getConfig: () => f.cfg, hub, log })
  await memory.setNoMemory(A, true)
  const event = (uid, segments) => ({
    post_type: 'message',
    message_type: 'group',
    group_id: 777,
    self_id: Number(BOT),
    user_id: Number(uid),
    message_id: Number(uid),
    sender: { user_id: Number(uid), nickname: uid },
    message: [...segments, { type: 'text', data: { text: '你好，画画吗' } }],
  })
  await hub.onMessage(event(A, [{ type: 'at', data: { qq: BOT } }]))
  await hub.onMessage(event('30000003', [{ type: 'reply', data: { id: '42' } }]))
  await hub.onMessage(event('30000004', []))
  const rows = hub.chatLogOf(day())
  assert.ok(rows.some((r) => r.uid === A && !r.forgottenAt && r.interaction.includes(A)))
  assert.equal(memory.remembers(A), false)
  assert.equal(memory.isAcquainted(A), true)
  assert.equal(memory.isAcquainted('30000003'), true)
  assert.equal(memory.isAcquainted('30000004'), false)
  assert.equal(memory.isAcquainted(B), true)
  await hub.capture(() =>
    hub.deliver('group:777#qq/adapter-onebot', '你好呀', {
      sourceUserId: '30000005',
    }),
  )
  assert.equal(memory.isAcquainted('30000005'), true)
  assert.ok(
    hub.chatLogOf(day()).some((r) => r.who === 'bot' && r.interaction?.includes('30000005')),
  )
  await memory.setNoMemory(A, false)
  await memory.deletePerson(A)
  assert.ok(
    hub
      .chatLogOf(day())
      .filter((r) => r.uid === A)
      .every((r) => r.forgottenAt),
  )
})

test('面板路由复用人物删除与不再记住接口；前端保留筛选并提供两次确认', async (t) => {
  const f = fixture(t, oldState())
  const routes = new Map()
  let toolFactory
  const command = {
    alias() {
      return this
    },
    description() {
      return this
    },
    action() {},
  }
  const register = (path, handler) => routes.set(path, handler)
  const effects = []
  t.after(() => effects.reverse().forEach((dispose) => dispose()))
  const database = await testDatabase(t)
  const state = async () => (await database.get('bot_memory', { scope: '' }))[0].state
  await apply(
    {
      scope: { isActive: true },
      database,
      chat: f.hub,
      config: {},
      logger: log,
      root: { config: f.cfg, read: () => f.cfg },
      dataDir: (...parts) => join(f.dir, ...parts),
      private: () => ({ command: () => command, middleware() {} }),
      provide() {},
      prompt: { section() {}, context() {}, append() {} },
      on() {},
      setInterval() {},
      effect: (dispose) => effects.push(dispose),
      server: { get: register, post: register, body: async (req) => req, query: (req) => req },
      tool(fn) {
        toolFactory = fn
      },
    },
    {},
  )
  const remember = toolFactory({
    chat: { kind: 'group', userId: A, chatId: 'group:777#qq/adapter-onebot' },
    sessionId: '',
  }).find((tool) => tool.name === 'aura-tool-remember')
  assert.equal(
    (await remember.execute({ text: '路过的阿甲喜欢茶' })).ok,
    false,
    '模型的记事工具也不能给路过群友建人物记忆',
  )
  assert.equal((await routes.get('/persona/person/no-memory')({ qq: A, enabled: true })).ok, true)
  assert.equal((await state()).profiles[A].noMemory, true)
  assert.equal((await routes.get('/persona/person/delete')({ qq: OWNER })).ok, false)
  assert.equal((await routes.get('/persona/person/delete')({ qq: A })).ok, true)
  assert.equal((await state()).profiles[A], undefined)
  const client = readClientSource()
  const deleteAction = client.slice(
    client.indexOf('const forgetPerson ='),
    client.indexOf('const toggleNoMemory ='),
  )
  assert.equal((deleteAction.match(/confirmAction\(/g) || []).length, 2)
  for (const label of [
    '所有群',
    '所有标签',
    '所有状态',
    '不再记住',
    '删除这个人',
    '只记住有交集的人',
  ])
    assert.ok(client.includes(label), label)
})
