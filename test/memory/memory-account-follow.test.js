import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testDatabase } from '../helpers/database.js'
import { hostCtx } from '../helpers/chat-facade.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { normalize } from '../../src/core/config/index.ts'
import { apply as applyMemory } from '../../packages/modules/memory/index.ts'
import { roomKey } from '../../src/core/bot/room.ts'

const silent = { info() {}, warn() {}, error() {}, debug() {} }
const SELF = '3141592653'
const OWNER = '90001'

function bot(id, { platform = 'qq', selfId = SELF, status = 'online' } = {}) {
  return { platform, id, selfId, status, supports: () => true }
}

async function boot(t, db, dir, bots, { profiles = [], owners, handlers = {} } = {}) {
  const routes = new Map()
  const cfg = normalize({
    owners: owners ?? [{ platform: 'qq', botId: bots[0]?.id || 'adapter-onebot', userId: OWNER }],
    memory: { enabled: true, dailyConsolidate: false },
  })
  const list = () => bots.slice()
  const svc = await applyMemory(
    {
      ...hostCtx({
        hub: {},
        bots: {
          get: (id, platform) =>
            bots.find((b) => b.id === id && (!platform || b.platform === platform)),
          list,
        },
      }),
      database: db,
      dataDir: (...parts) => {
        const p = join(dir, ...parts)
        mkdirSync(p, { recursive: true })
        return p
      },
      config: cfg.memory,
      root: { config: cfg, read: () => cfg },
      logger: silent,
      harness: {},
      services: { get: (name) => (name === 'bot-profiles' ? { all: () => profiles } : undefined) },
      tool() {},
      on(name, fn) {
        ;(handlers[name] ||= []).push(fn)
      },
      setInterval() {},
      prompt() {},
      provide() {},
      private: () => ({
        command: () => ({
          alias() {
            return this
          },
          description() {
            return this
          },
          action() {
            return this
          },
        }),
        middleware() {},
      }),
      server: {
        get: (p, fn) => routes.set(`GET ${p}`, fn),
        post: (p, fn) => routes.set(`POST ${p}`, fn),
        body: async (req) => req.body || {},
        query: (req) => req.query || {},
      },
    },
    {},
  )
  t.after(() => svc.close?.())
  return { svc, routes, cfg }
}

const texts = async (routes, botId, platform = 'qq') =>
  (await routes.get('GET /memories')({ query: { platform, botId } })).items
    .map((i) => i.text)
    .sort()

const room = (botId, id = OWNER, type = 'private') =>
  roomKey({ platform: 'qq', botId, type, id })

test('同一个 QQ 号从手动 OneBot 换成 NotRainMeow 后，记忆跟着号走', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))

  const first = await boot(t, db, dir, [bot('adapter-onebot')])
  await first.svc.add({
    text: '主人喜欢喝红茶',
    about: OWNER,
    chatId: room('adapter-onebot'),
    selfId: SELF,
  })
  assert.deepEqual(await texts(first.routes, 'adapter-onebot'), ['主人喜欢喝红茶'])

  // 重启后换成 NotRainMeow 自动接入：同一个号，换了连接实例名
  const second = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')])
  assert.deepEqual(await texts(second.routes, 'adapter-onebot-notrainmeow'), ['主人喜欢喝红茶'])
  // 房间键跟着换成新实例，按账号过滤的地方才认得出
  const item = (
    await second.routes.get('GET /memories')({
      query: { platform: 'qq', botId: 'adapter-onebot-notrainmeow' },
    })
  ).items[0]
  assert.equal(item.chatId, room('adapter-onebot-notrainmeow'))
  // 旧的那份原样留着
  assert.deepEqual(await texts(second.routes, 'adapter-onebot'), ['主人喜欢喝红茶'])

  // 再重启一次不会重复并
  const third = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')])
  assert.deepEqual(await texts(third.routes, 'adapter-onebot-notrainmeow'), ['主人喜欢喝红茶'])

  // 在新连接下记的新东西，换回手动 OneBot 也带回去
  await third.svc.add({
    text: '主人这周在准备考试',
    about: OWNER,
    chatId: room('adapter-onebot-notrainmeow'),
  })
  const back = await boot(t, db, dir, [bot('adapter-onebot')])
  assert.deepEqual((await texts(back.routes, 'adapter-onebot')).sort(), [
    '主人喜欢喝红茶',
    '主人这周在准备考试',
  ].sort())
})

async function seed(db, scope, state) {
  db.extend(
    'bot_memory',
    { scope: 'string', version: 'unsigned', state: 'json' },
    { primary: 'scope' },
  )
  await db.prepared()
  await db.upsert('bot_memory', [{ scope, version: 1, state }])
}

const oldKey = (botId) => JSON.stringify(['qq', botId])
const profile = (botId, selfId) => ({ instance: botId, platform: 'qq', botId, selfId })
const groupItem = (id, text, selfId) => ({
  id,
  text,
  chatId: room('adapter-onebot', '777', 'group'),
  scope: 'group',
  selfId,
  at: 1,
})

test('修之前留下的旧档案：靠机器人档案表里记的号认出来', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [{ id: 'a1', text: '主人怕冷', about: OWNER, chatId: room('adapter-onebot'), at: 1 }],
    profiles: { [OWNER]: { name: '主人', alias: '阿辉' } },
    insights: { [room('adapter-onebot')]: [{ id: 'i1', text: '先接话再提建议' }] },
  })
  const { routes, svc } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')], {
    profiles: [profile('adapter-onebot', SELF)],
  })
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['主人怕冷'])
  const insights = (
    await routes.get('GET /insights')({
      query: { platform: 'qq', botId: 'adapter-onebot-notrainmeow' },
    })
  ).items
  assert.ok(JSON.stringify(insights).includes('先接话再提建议'))
  assert.ok(!JSON.stringify(insights).includes('#qq/adapter-onebot"'))
  assert.ok(svc)
})

test('修之前留下的旧档案：档案表里没有时，靠群记忆上记的号认出来', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [
      groupItem('g1', '群里周五开黑', SELF),
      { id: 'p1', text: '主人喜欢猫', about: OWNER, chatId: room('adapter-onebot'), at: 2 },
    ],
  })
  const { routes } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')])
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['群里周五开黑', '主人喜欢猫'].sort())
})

test('不同的号不会被并到一起', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [groupItem('x1', '别的号的记忆', '10086')],
  })
  const { routes } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')], {
    profiles: [profile('adapter-onebot', '10086')],
  })
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), [])
})

test('默认机器人里只装着这个号的记忆时，也一起并过来，默认机器人那份不动', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, '', {
    items: [
      groupItem('d1', '群里周五开黑', SELF),
      { id: 'd2', text: '主人怕冷', about: OWNER, chatId: room('adapter-onebot'), at: 2 },
    ],
  })
  const { routes } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')])
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['群里周五开黑', '主人怕冷'].sort())
  const rows = await db.get('bot_memory', { scope: '' })
  assert.equal(rows[0].state.items.length, 2)
  assert.equal(rows[0].version, 1)
})

test('当前这份已有内容时，合并前先备份', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [{ id: 'a1', text: '主人怕冷', about: OWNER, chatId: room('adapter-onebot'), at: 1 }],
  })
  await seed(db, oldKey('adapter-onebot-notrainmeow'), {
    items: [
      { id: 'n1', text: '主人在学土木', about: OWNER, chatId: room('adapter-onebot-notrainmeow'), at: 2 },
    ],
  })
  const { routes } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')], {
    profiles: [profile('adapter-onebot', SELF)],
  })
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['主人怕冷', '主人在学土木'].sort())
  const backups = readdirSync(join(dir, 'memory-backups'))
  assert.equal(backups.length, 1)
})

test('号上线时（login 事件）才知道是哪个号，也会并', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [{ id: 'a1', text: '主人怕冷', about: OWNER, chatId: room('adapter-onebot'), at: 1 }],
    account: { platform: 'qq', selfId: SELF },
  })
  const bots = []
  const handlers = {}
  const { routes } = await boot(t, db, dir, bots, { handlers, owners: [] })
  assert.ok(!existsSync(join(dir, 'memory-backups')))
  bots.push(bot('adapter-onebot-notrainmeow'))
  for (const fn of handlers['login-added'] || [])
    await fn({ platform: 'qq', botId: 'adapter-onebot-notrainmeow', selfId: SELF, bot: bots[0] })
  // 合并排在队列里，等它跑完
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['主人怕冷'])
})

test('面板里可以把同一个号的两份记忆直接合并（不调用模型）', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  await seed(db, oldKey('adapter-onebot'), {
    items: [{ id: 'a1', text: '主人怕冷', about: OWNER, chatId: room('adapter-onebot'), at: 1 }],
  })
  const { routes } = await boot(t, db, dir, [bot('adapter-onebot-notrainmeow')])
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), [])
  const r = await routes.get('POST /memory/account/merge')({
    body: { from: oldKey('adapter-onebot'), to: oldKey('adapter-onebot-notrainmeow') },
  })
  assert.equal(r.ok, true, r.message)
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['主人怕冷'])
  const again = await routes.get('POST /memory/account/merge')({
    body: { from: oldKey('adapter-onebot'), to: oldKey('adapter-onebot-notrainmeow') },
  })
  assert.equal(again.message, '没有需要合并的新记忆')
  assert.deepEqual(await texts(routes, 'adapter-onebot-notrainmeow'), ['主人怕冷'])
})

test('默认机器人每次启动都挑同一个在线的号，不看连接先后', async (t) => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mem-follow-'))
  t.after(() => cleanupDir(dir))
  const offline = bot('adapter-onebot', { status: 'offline' })
  const online = bot('adapter-onebot-notrainmeow')
  const sandbox = bot('sandbox-bot', { platform: 'sandbox', selfId: 'sandbox' })
  for (const order of [
    [sandbox, offline, online],
    [online, sandbox, offline],
    [offline, online, sandbox],
  ]) {
    const { routes } = await boot(t, db, dir, order, { owners: [] })
    const { bots } = await routes.get('GET /memory/bots')({ query: {} })
    assert.equal(bots.find((b) => b.isDefault)?.botId, 'adapter-onebot-notrainmeow')
  }
})
