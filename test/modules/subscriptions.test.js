import { registerDeliveryTests } from './subscriptions-delivery.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../packages/modules/subscriptions/index.ts'

function fixture(t, access = () => true) {
  const root = mkdtempSync(join(tmpdir(), 'subscription-board-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const delivered = []
  const bots = ['qq', 'telegram'].map((platform, i) => ({
    platform,
    id: platform + self(i),
    selfId: self(i),
    status: 'online',
    sendMessage: async (id) => {
      delivered.push([platform, id])
      return ['m']
    },
    sendPrivateMessage: async (id) => {
      delivered.push(['private', id])
      return ['p']
    },
  }))
  function self(i) {
    return String(100 + i)
  }
  const gate = {
    groups: [
      { platform: 'qq', id: '1' },
      { platform: 'telegram', id: 'room*' },
    ],
    privateUsers: [{ platform: 'telegram', id: '8' }],
    blockedUsers: [],
    blockedGroups: [],
  }
  const origin = { type: 'group', id: '1', botId: bots[0].id, platform: 'qq', selfId: '100' }
  const ctx = {
    subscriptionAccess: access,
    root: { config: { enabled: true, inboundAccess: gate } },
    signal: new AbortController().signal,
    bots: { list: () => bots, get: (id) => bots.find((b) => b.id === id) },
    require: () => ({
      list: (table, platform) => ({
        rows:
          platform === 'qq'
            ? []
            : table === 'channels'
              ? [
                  { id: 'room3', kind: 'channel', name: '开发频道' },
                  { id: 'unknown', kind: 'group', name: '不可见' },
                ]
              : [
                  { id: '8', kind: 'user', alias: '小绘', channelId: ['room3', 'unknown'] },
                  { id: '9', kind: 'user', channelId: [] },
                ],
      }),
    }),
    server: {
      get: (path, f) => (ctx[path === '/subscriptions/board' ? 'read' : 'targets'] = f),
      post: (_, f) => (ctx.write = f),
      body: (x) => x,
    },
    dataDir: (f) => join(root, f),
    text: { sent: (r) => r?.length > 0 },
    logger: { warn() {} },
    provide: (_, v) => (ctx.api = v),
    events: {},
    on(name, f) {
      ctx.events[name] = f
    },
    tool(f) {
      ctx.tools = f
    },
  }
  const plugin = 'owner/plugin@1'
  const feature = 'feed'
  function start() {
    apply(ctx)
    return ctx.api.register(plugin, {
      name: '更新',
      features: [
        { id: feature, name: '动态' },
        { id: 'game', name: '游戏' },
      ],
      origins: () => [origin],
    })
  }
  const off = start()
  const send = (key, options = {}, signal) =>
    ctx.api.publish(plugin, { feature, key, content: 'test', ...options }, signal)
  return { ctx, bots, gate, origin, delivered, send, start, off, plugin }
}

registerDeliveryTests({ fixture })

test('本群订阅按真实来源分页查重，移除重复不退订同名玩家或其他群', async (t) => {
  const { ctx, bots, origin, off } = fixture(t)
  off()
  let rows = ['A', 'B', 'C'].map((binding) => ({ ...origin, binding, memberId: 'C' }))
  rows.push({ ...origin, binding: 'another', id: '2' })
  rows.push({ ...origin, binding: 'other-account', selfId: '101' })
  const singles = Array.from({ length: 11 }, (_, i) => ({
    id: 'steam:' + i,
    name: '同名',
    origins: [{ ...origin, binding: 'id-' + i }],
  }))
  const calls = []
  ctx.api.register('steam@1', {
    name: 'Steam',
    features: () => [
      ...singles,
      { id: 'steam:C', identity: 'SteamID64 C', name: '同名', origins: rows },
    ],
    async deduplicate({ target, bindings, feature, valid }) {
      assert.ok(valid())
      assert.deepEqual(target, origin)
      calls.push([feature, bindings])
      rows = rows.filter((r) => !['A', 'B'].includes(r.binding))
      return { ok: true, removed: 2 }
    },
    async cancel() {
      throw Error('不能用逐条退订代替去重')
    },
  })
  let text = '帮我梳理一下本群订阅，看看有没有重复'
  let authority = 5
  const turn = {
    target: origin,
    session: { bot: bots[0], platformTurn: true, authority: 5 },
    selfId: '100',
    sourceMessage: (id) => (id === 'request' ? { userId: 'C', authority, text } : undefined),
  }
  let awakened = 0
  ctx.requestTurn = () => awakened++
  ctx.events.message({ target: origin, userId: 'C', bot: bots[0], content: text })
  assert.equal(awakened, 1)
  const call = (name, args = {}) =>
    ctx
      .tools(turn)
      .find((x) => x.name === 'subscription_' + name)
      .execute({ messageId: 'request', ...args })
  const first = await call('records')
  assert.equal(first.total, 12)
  assert.equal(first.subscriptions, 14)
  assert.equal(first.hasMore, true)
  assert.equal(first.redundant, 2)
  assert.equal((await call('records', { page: 2 })).rows.length, 2)
  const list = await call('records', { mode: 'duplicates' })
  assert.equal(list.total, 1)
  assert.equal(list.rows[0].identity, 'SteamID64 C')
  assert.equal(list.rows[0].count, 3)
  assert.equal(list.rows[0].subscriptions[0].memberId, 'C')
  assert.equal((await call('deduplicate')).ok, false)
  text = '不要移除重复订阅'
  assert.equal((await call('deduplicate')).ok, false)
  text = '只清理小鱼的重复订阅'
  assert.equal((await call('deduplicate')).ok, false)
  text = '帮我梳理一下本群订阅，移除重复'
  assert.equal((await call('cancel', { ref: first.rows[0].ref })).ok, false)
  assert.equal((await call('deduplicate', { groupId: '2' })).ok, false)
  authority = 2
  assert.equal((await call('deduplicate')).ok, false)
  authority = 5
  rows[0].memberId = 'B'
  assert.equal((await call('deduplicate')).skippedCount, 1)
  rows[0].memberId = 'C'
  rows[0].mode = 'one'
  assert.equal((await call('deduplicate')).skippedCount, 1)
  rows[0].mode = 'all'
  assert.deepEqual(calls, [])
  assert.equal((await call('deduplicate')).removed, 2)
  assert.equal((await call('deduplicate')).removed, 0)
  assert.deepEqual(calls, [['steam:C', ['A', 'B', 'C']]])
  assert.equal((await call('records')).redundant, 0)
  assert.deepEqual(
    rows.map((r) => r.binding),
    ['C', 'another', 'other-account'],
  )
})

test('读取失败的来源单列，未支持安全合并的插件不尝试退订', async (t) => {
  const { ctx, bots, origin } = fixture(t)
  ctx.api.register('broken', {
    name: '不可用',
    features() {
      throw Error('private error')
    },
  })
  let cancelled = false
  ctx.api.register('other', {
    name: '第三方',
    features: [{ id: 'feed', name: '动态' }],
    origins: () => ['x', 'y'].map((binding) => ({ ...origin, binding })),
    cancel() {
      cancelled = true
    },
  })
  const tools = ctx.tools({
    target: origin,
    session: { bot: bots[0], platformTurn: true, authority: 5 },
    selfId: '100',
    sourceMessage: () => ({ userId: 'A', authority: 5, text: '清理重复订阅' }),
  })
  const run = (name) =>
    tools.find((x) => x.name === 'subscription_' + name).execute({ messageId: 'r' })
  const list = await run('records')
  assert.equal(list.total, 3)
  assert.deepEqual(list.unavailable, ['broken'])
  const result = await run('deduplicate')
  assert.equal(result.skippedCount, 1)
  assert.equal(result.removed, 0)
  assert.equal(cancelled, false)
})
