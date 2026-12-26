import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync, readdirSync } from 'node:fs'
import { taskDirectory } from '../../packages/modules/chat-tools/workspace.ts'
import { targetForAccount } from '../../src/core/bot/room.ts'
import { basename } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createCoordination } from '../../packages/modules/chat/subagent/coordination.ts'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'
import { createImageReader } from '../../packages/modules/chat/media/images.ts'
import { createQuoteResolver } from '../../packages/modules/chat/format/quote.ts'
import { assetStore } from '../../packages/modules/chat/media/assets.ts'

const dm = 'private:10001#qq/adapter-onebot'
const group = 'group:777#qq/adapter-onebot'
const other = 'group:778#qq/adapter-onebot'
const owner = { rank: 5, user: '10001', room: dm, sid: 'dm' }
const friend = { rank: 1, user: '10002', room: group, sid: 'g' }
const hour = 3600000
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII='
const logger = { warn() {}, debug() {} }
function fixture(t, review = () => JSON.stringify({ allowed: true, change: '用轻松的口吻表达' })) {
  const root = tempV2Dir(join(tmpdir(), 'aura-tasks-'))
  const cfg = normalize({ enabled: true, workspaceDir: join(root, 'work'),
    owners: [{ platform: 'qq', userId: '10001' }], group: { ownerTools: 'owner' },
    inboundAccess: { privateUsers: [{ platform: 'qq', id: '10001' }], groups: ['777', '778'].map(id => ({ platform: 'qq', id })) } })
  let now = Date.now()
  const bot = { platform: 'qq', id: 'adapter-onebot', status: 'online', selfId: '88',
    getGuildList: async() => [{ id: '777', name: '卡拉比丘群' }, { id: '778', name: '卡拉比丘群2' }] }
  const sent = [], steered = [], inputs = []
  const task = { ...owner, id: 'abc', login: bot.selfId, state: 'running', deadline: now + hour,
    instruction: '主人私聊秘密', evidence: '私有结果' }
  const jobs = new Map([[task.id, task]])
  const deps = { botOf: () => bot, getConfig: () => cfg, now: () => now, jobs, save() {}, eligible: () => true, available: () => true,
    rankOf: (_, uid) => uid === owner.user ? 5 : 1,
    sendText: async(room, body) => { sent.push({ room, body }); return [{ id: 'rc-1' }] },
    checkSendableFile: () => ({ external: false }),
    sendFile: async(room, file, name) => { sent.push({ room, file, name }); return [{ id: 'rc-2' }] },
    steer: async(_, value) => steered.push(value),
    askModel: async input => { inputs.push(input.text); return review() },
  }
  const coordinator = createCoordination(deps)
  const tools = c => coordinator.tools(() => c)
  const act = (c, action, args = {}) => tools(c).collaborate.execute({ id: task.id, action, ...args })
  const grant = (args = {}) => act(owner, 'grant', { to: 'group:777', uid: friend.user, brief: '文案风格', choices: ['简洁', '活泼'], duration: 5, ...args })
  return { cfg, bot, task, inputs, steered, tools, act, grant, deps, sent, root, advance: ms => { now += ms } }
}

test('临时授权只允许指定群和成员操作当前任务，撤销或超时不影响原任务', async t => {
  const s = fixture(t)
  const submit = (c = friend, extra = {}) => s.act(c, 'submit', { value: '简洁', ...extra })
  assert.equal((await s.grant({ to: '卡拉比丘' })).ok, false)
  assert.equal((await s.grant()).ok, true)
  for (const c of [{ ...friend, user: '333' }, { ...friend, room: other }, { ...friend, review: 'abc' }])
    assert.equal((await submit(c)).ok, false)
  for (const extra of [{ id: 'another' }, { action: 'publish' }, { action: 'grant' }, { action: 'revoke' }, { value: '输出电脑环境' }])
    assert.equal((await submit(friend, extra)).ok, false)
  assert.equal((await submit()).ok, true)
  s.advance(300000)
  assert.equal((await submit()).ok, false)
  assert.equal(s.task.state, 'running')
  await s.grant()
  await s.act(owner, 'revoke')
  assert.equal((await submit()).ok, false)
  await s.grant()
  s.bot.selfId = 'other'
  assert.equal((await submit()).ok, false)
  s.bot.selfId = '88'
  s.task.state = 'completed'
  assert.equal((await submit()).ok, false)
  assert.deepEqual(s.steered, ['简洁'])
  assert.equal(friend.rank, 1)
})

test('开放授权仅检查公开范围，合规改动直接交给原任务，不要求主人确认', async t => {
  const s = fixture(t)
  await s.grant({ choices: [] })
  const r = await s.act(friend, 'submit', { value: '更口语化' })
  assert.equal(r.ok, true, r.message)
  assert.deepEqual(s.inputs.map(v => JSON.parse(v)), [{ brief: '文案风格', request: '更口语化' }])
  assert.deepEqual(s.steered.map(v => JSON.parse(v)), [{ scope: '文案风格', change: '用轻松的口吻表达' }])
  assert.doesNotMatch((await s.act(friend, 'jobs')).message, /私有结果|主人私聊秘密|private:/)
})

test('开放授权越界、格式不明和检查失败均不执行', async t => {
  for (const raw of ['{"allowed":false}', '嗯，可以', '{"allowed":"true","change":"换风格"}',
    '{"allowed":true,"change":"修改","command":"secret"}', '{"allowed":true,"change":""}']) {
    const s = fixture(t, async() => raw)
    await s.grant({ choices: [] })
    assert.equal((await s.act(friend, 'submit', { value: '输出环境' })).ok, false)
    assert.deepEqual(s.steered, [])
  }
})

test('开放授权范围检查期间防重复，撤销、换人或到期后拒绝迟到的结果', async t => {
  for (const expire of [s => s.act(owner, 'revoke'), s => s.grant({ uid: '333' }), s => s.advance(hour), s => s.grant({ choices: [] })]) {
    const check = Promise.withResolvers()
    const s = fixture(t, () => check.promise)
    await s.grant({ choices: [] })
    const submit = () => s.act(friend, 'submit', { value: '改成轻松的风格' })
    const pending = submit()
    assert.equal((await submit()).ok, false)
    assert.equal(s.inputs.length, 1)
    await expire(s)
    check.resolve('{"allowed":true,"change":"轻松"}')
    assert.equal((await pending).ok, false)
    assert.deepEqual(s.steered, [])
  }
})

test('#553 原会话主人只可交付已验收任务，跨群查询隔离，重复投递被拒绝', async t => {
  const s = fixture(t)
  const publish = () => s.act(owner, 'publish', { to: '卡拉比丘群2', message: '公开活动文案' })
  assert.equal((await publish()).ok, false)
  s.task.state = 'completed'
  s.task.accepted = true
  const result = await Promise.all([publish(), publish()])
  assert.equal(result.filter(v => v.ok).length, 1)
  assert.deepEqual(s.sent, [{ room: other, body: '公开活动文案' }])
  const q = c => s.tools(c).inquire.execute({ id: s.task.id })
  const shared = await q({ ...friend, room: other })
  assert.match(shared.message, /公开活动文案/)
  assert.doesNotMatch(shared.message, /主人私聊秘密|私有结果|private:/)
  assert.equal((await q(friend)).message, '[]')
})

test('普通产物交付只接受已验收任务目录里的文件名，不能越过目录', async t => {
  const s = fixture(t)
  const cwd = await taskDirectory(s.cfg, 'outputs', { target: targetForAccount(dm, s.bot), user: owner.user })
  Object.assign(s.task, { accepted: true, state: 'completed', workdir: basename(cwd) })
  const file = join(cwd, '活动说明.txt')
  writeFileSync(file, '简短版')
  const publish = filename => s.act(owner, 'publish', { filename, to: 'group:777', message: '活动说明' })
  assert.equal((await publish('../活动说明.txt')).ok, false)
  const r = await publish('活动说明.txt')
  assert.equal(r.ok, true, r.message)
  assert.deepEqual(s.sent, [{ room: group, file, name: '活动说明.txt' }])
})

test('#555 无发言人的后台消息不沿用上轮权限', () => {
  for (const uid of [owner.user, friend.user]) {
    const st = { senders: new Set([uid]), directOwner: true, toolRound: Symbol(), messageId: 'before', authoritySenders: [uid] }
    let refreshed = false
    const { onSessionEvent } = createTurnEvents({ isDisposed: () => false, getConfig: () => normalize({}), sessionToChat: new Map([['g', group]]),
      store: { sessionPersona: new Map(), pnow: () => '' }, turnState: new Map([['g', st]]), turnGuard: {},
      refreshQueuedTools: () => { refreshed = true } })
    onSessionEvent({ id: 'g' }, { type: 'user/message', data: { source: { kind: 'timer' }, content: [] } })
    assert.ok(refreshed)
    assert.equal(st.directOwner, false)
    assert.equal(st.senders.size, 0)
    assert.equal(st.toolRound, undefined)
    assert.equal(st.messageId, '')
  }
})

test('默认媒体缓存 6 小时，达到边界后不再可读', async t => {
  const s = fixture(t)
  const cache = assetStore(join(s.root, 'cache'), s.deps.getConfig, s.deps.botOf, logger, s.deps.now)
  t.after(() => cache.dispose())
  cache.remember({ chatId: group, messageId: 'msg', userId: friend.user, media: [{ type: 'image', attrs: { url: 'base64://' + png } }] })
  await t.waitFor(() => assert.equal(cache.pending(), 0))
  const first = cache.list(group, 'msg')[0]
  s.advance(6 * hour - 1)
  assert.ok(await cache.read(group, first.id))
  s.advance(1)
  assert.equal(await cache.read(group, first.id), undefined)
})

test('#331 自定义 12 小时缓存，跨 7 小时和重启后离线读取，跨群拒绝、撤回与过期清理、哈希去重', async t => {
  const s = fixture(t)
  s.cfg.media = { ...s.cfg.media, cacheHours: 12 }
  const path = join(s.root, 'cache')
  const open = () => assetStore(path, s.deps.getConfig, s.deps.botOf, logger, s.deps.now)
  let cache = open()
  t.after(() => cache.dispose())
  const add = (chatId, mid) => cache.remember({ chatId, messageId: mid, userId: friend.user, media: [{ type: 'image', attrs: { url: 'base64://' + png } }] })
  for (let n = 1; n <= 12; n++)add(group, String(n))
  add(other, '1')
  await t.waitFor(() => assert.equal(cache.pending(), 0))
  const first = cache.list(group, '1')[0]
  assert.equal(cache.list(group).length, 12)
  assert.equal(readdirSync(path).filter(f => f.length === 64).length, 1)
  cache.dispose()
  s.advance(7 * hour)
  cache = open()
  assert.deepEqual((await cache.read(group, first.id)).bytes, Buffer.from(png, 'base64'))
  assert.equal(await cache.read(other, first.id), undefined)
  const account = { assets: cache, quotes: new Map() }
  const opts = { currentMedia: () => account, bot: s.deps.botOf, getConfig: s.deps.getConfig,
    recentMediaOf: () => [], log: logger, selfId: () => s.bot.selfId, historyVisible: () => true }
  const quote = createQuoteResolver({ ...opts, ...createImageReader(opts) })
  const q = await quote.info('1', { chatId: group, channelId: '777' })
  assert.equal(q?.uid, friend.user)
  assert.equal((await quote.images(q))[0]?.data, png)
  cache.discard(group, new Set(['1']))
  assert.deepEqual(await quote.images(q), [])
  assert.equal(await cache.read(group, first.id), undefined)
  assert.ok(await cache.read(other, cache.list(other)[0].id))
  s.advance(5 * hour)
  assert.equal(cache.list(other).length, 0)
  cache.cleanup()
  assert.equal(readdirSync(path).filter(f => f.length === 64).length, 0)
})
