import { filterGroup } from '../helpers/canvas-filter.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { startDatabase } from '../../packages/modules/database/engine.ts'
import { OneBotBot } from '../../packages/adapters/qq/onebot-v11/src/bot.ts'
import { chatNotice } from '../../packages/adapters/qq/onebot-v11/src/notices.ts'
import { inboundOf } from '../../packages/adapters/qq/onebot-v11/src/inbound.ts'
import { apply } from '../../packages/modules/subscriptions/index.ts'

export function registerDeliveryTests({ fixture }) {
  test('订阅面板只读，只投递给来源实际绑定的同一账号会话，重复事件不重投', async (t) => {
    const { ctx, gate, origin, send, delivered, off, bots } = fixture(t)
    assert.equal(ctx.write, undefined)
    const board = await ctx.read()
    assert.deepEqual(
      board.targets.map((t) => t.id),
      ['1', 'room3', '8'],
    )
    assert.deepEqual(board.targets[2].seenIn, ['开发频道'])
    assert.deepEqual(board.sources[0].features[0].targets, [board.targets[0].key])
    assert.equal((await send('empty')).ok, false)
    for (const source of [board.targets[1], board.targets[2], { ...origin, selfId: 'bad' }])
      assert.equal((await send('bad', { source })).ok, false)
    const publish = () => send('event', { source: origin })
    assert.equal((await publish()).receipts.length, 1)
    assert.equal((await publish()).receipts.length, 0)
    assert.deepEqual(delivered, [['qq', '1']])
    bots[0].selfId = 'new'
    assert.equal((await send('other', { source: origin })).ok, false)
    bots[0].selfId = '100'
    gate.groups.shift()
    assert.deepEqual((await ctx.read()).sources[0].features[0].targets, [])
    assert.equal((await send('blocked', { source: origin })).ok, false)
    off()
    assert.deepEqual((await ctx.read()).sources, [])
  })
  test('沙盒即使曾经加入订阅白名单，也不会参与后台投递', async (t) => {
    const { ctx, origin, send, bots, gate, delivered } = fixture(t)
    bots[0].platform = origin.platform = gate.groups[0].platform = 'sandbox'
    assert.ok(!(await ctx.read()).targets.some((target) => target.platform === 'sandbox'))
    assert.equal((await send('sandbox', { source: origin })).ok, false)
    assert.deepEqual(delivered, [])
  })

  test('通配白名单中未进入通讯录的群也能显示实际绑定的群号', async (t) => {
    const { ctx, gate, origin } = fixture(t)
    gate.groups[0].id = 'room*'
    origin.id = 'room42'
    const board = await ctx.read()
    const target = board.targets.find((t) => t.id === origin.id)
    assert.equal(target.name, 'room42')
    assert.deepEqual(board.sources[0].features[0].targets, [target.key])
  })
  test('来源实例的分组限制同时约束投递、引用、历史查询和退订，同名其他实例仍然可用', async t => {
    const { allows, set } = filterGroup('owner/plugin@1')
    const { ctx, bots, origin, send, plugin, delivered } = fixture(t, allows)
    const source = { name: '动态', features: [{ id: 'feed', name: '动态', origins: [{ ...origin, binding: 'a' }] }] }
    ctx.api.register('owner/plugin@2', source)
    const publish = () => send('notice', { source: origin })
    const rule = { field: 'userId', op: 'eq', value: 'alice' }
    set(rule)
    assert.equal((await publish()).ok, false)
    assert.equal((await ctx.api.publish('owner/plugin@2', { feature: 'feed', key: 'ok', content: '文本', source: origin })).ok, true)
    assert.equal(delivered.length, 1)
    set()
    bots[0].sendMessage = async () => ['receipt']
    assert.equal((await publish()).ok, true)
    const event = { target: origin, selfId: '100', messageId: 'receipt' }
    const quote = ctx.events['chat/quote-source']
    assert.match(quote(event).text, /owner\/plugin@1/)
    const turn = { target: origin, selfId: '100', session: { bot: bots[0], platformTurn: true, authority: 4 },
      sourceMessage: () => ({ userId: 'bob', authority: 4, text: '退订', replyId: 'receipt' }) }
    const history = () => ctx.tools(turn).find(x => x.name === 'subscription_records')
      .execute({ messageId: 'request', mode: 'recent' })
    assert.equal((await history()).quoted.plugin, plugin)
    set(rule)
    assert.equal(quote(event), undefined)
    const result = await history()
    assert.equal(result.quoted, null)
    assert.deepEqual(result.rows.map(r => r.plugin), ['owner/plugin@2'])
    assert.equal((await ctx.tools(turn).find(x => x.name === 'subscription_cancel').execute({ messageId: 'request' })).ok, false)
  })

  test('异步读取订阅目标期间撤销来源的分组权限，旧请求不得发送或消耗投递记录', async t => {
    const { allows, set } = filterGroup('owner/plugin@1')
    const { ctx, plugin, off, origin, delivered, send } = fixture(t, allows)
    off()
    const started = Promise.withResolvers()
    const pending = Promise.withResolvers()
    ctx.api.register(plugin, {
      name: '新闻', features: [{ id: 'feed', name: '新闻动态' }],
      origins: async () => { started.resolve(); await pending.promise; return [origin] },
    })
    const publish = () => send('delayed', { source: origin })
    const first = publish()
    await started.promise
    set({ field: 'platform', op: 'eq', value: 'telegram' })
    pending.resolve()
    assert.equal((await first).ok, false)
    assert.equal(delivered.length, 0)
    set()
    assert.equal((await publish()).ok, true)
    assert.deepEqual(delivered, [['qq', '1']])
  })

  test('失败重试保留账号和目标，过期、停用与取消状态阻断投递', async (t) => {
    const { ctx, origin, send, bots, start, delivered } = fixture(t)
    const sendMessage = bots[0].sendMessage
    bots[0].sendMessage = async () => {
      throw Error('offline')
    }
    const publish = () => send('retry', { source: origin })
    assert.equal((await publish()).ok, false)
    start()
    bots[0].sendMessage = sendMessage
    assert.equal((await publish()).ok, false)
    const clock = Date.now
    t.mock.method(Date, 'now', () => clock() + 6100)
    assert.equal((await publish()).ok, true)
    assert.equal((await send('expired', { source: origin, expiresAt: 1 })).ok, false)
    assert.equal((await send('aborted', { source: origin }, AbortSignal.abort())).ok, false)
    ctx.root.config.debug = true
    assert.equal((await send('debug', { source: origin })).ok, true)
    ctx.root.config.enabled = false
    ctx.root.config.debug = false
    assert.equal((await send('disabled', { source: origin })).ok, false)
    assert.deepEqual(delivered, [['qq', '1'], ['qq', '1']])
  })
  test('同名玩家按来源隔离，私聊和群独立，退订后旧任务不能继续投递', async (t) => {
    const { ctx, origin, delivered } = fixture(t)
    const dm = { platform: 'telegram', botId: 'telegram101', selfId: '101', type: 'private', id: '8' }
    const entries = [
      { id: 'p1', name: '小绘', origins: [origin] },
      { id: 'p2', name: '小绘', origins: [dm] },
    ]
    ctx.api.register('players', { name: '玩家', features: () => entries })
    const publish = (feature, source, key = 'a') =>
      ctx.api.publish('players', { feature, source, key, content: 'test' })
    assert.equal((await publish('p1', dm)).ok, false)
    assert.equal((await publish('p1', origin)).ok, true)
    assert.equal((await publish('p2', dm)).ok, true)
    entries[1].origins = []
    assert.equal((await publish('p2', dm, 'b')).ok, false)
    assert.deepEqual(delivered, [
      ['qq', '1'],
      ['private', '8'],
    ])
  })
  test('旧画布不会跨机器人转发或自动恢复已暂停的订阅', async (t) => {
    const { ctx, origin, delivered, plugin, start, send } = fixture(t)
    const other = (await ctx.read()).targets[1].key
    writeFileSync(
      ctx.dataDir('routes.json'),
      JSON.stringify({
        [JSON.stringify([plugin, 'feed'])]: {
          custom: true,
          routes: [{ mode: 'all', targets: [other], chance: 100 }],
        },
      }),
    )
    origin.binding = 'old'
    start()
    assert.equal((await send('a', { source: origin })).ok, false)
    assert.equal((await ctx.read()).sources[0].features[0].paused, 1)
    origin.binding = 'new'
    assert.equal((await send('b', { source: origin })).ok, true)
    assert.deepEqual(delivered, [['qq', '1']])
  })
  test('订阅白名单按机器人补全群名，持久化后不重复查询，保留备注、私聊和新消息里的名称', async (t) => {
    const { ctx, gate, bots } = fixture(t)
    const root = mkdtempSync(join(tmpdir(), 'subscription-names-'))
    const legacy = join(root, 'identity.sqlite')
    const backend = { path: join(root, 'db.sqlite') }
    const directory = createIdentityDirectory(
      () => legacy,
      () => ({}),
    )
    let engine = await startDatabase(backend, legacy, directory)
    t.after(async () => {
      await engine.close()
      directory.close()
      rmSync(root, { recursive: true, force: true })
    })
    ctx.require = () => directory
    const scope = { platform: 'qq', botId: bots[0].id }
    const calls = []
    const bot = new OneBotBot({
      id: scope.botId,
      selfId: '100',
      isConnected: () => true,
      call: async (action, params) => {
        calls.push([action, params.group_id])
        if (params.group_id === '3') throw Error('未授权')
        return { group_id: params.group_id, group_name: ' 测试群' + params.group_id + ' ' }
      },
    })
    bot.markOnline()
    bots[0] = bot
    gate.groups = ['1', '2', '3', '4'].map((id) => ({ platform: 'qq', id }))
    gate.privateUsers = [{ platform: 'qq', id: '1' }]
    const message = (id, name) =>
      inboundOf({ message_type: 'group', group_id: id, group_name: name, user_id: '1', message: [] })
    await directory.observe(scope, message('1'))
    await directory.observe(scope, message('4', '已知名称'))
    await directory.observe(scope, message('4', '4'))
    await directory.observe(scope, message('5'))
    await directory.observe({ ...scope, botId: 'other' }, message('1', '其他机器人'))
    const [board, other] = await Promise.all([ctx.read(), ctx.read()])
    assert.deepEqual((await ctx.targets()).targets, board.targets)
    assert.deepEqual(other.targets, board.targets)
    assert.deepEqual(
      calls,
      ['1', '2', '3'].map((id) => ['get_group_info', id]),
    )
    const group = (rows, id) => rows.find((row) => row.type === 'group' && row.id === id)
    assert.equal(group(board.targets, '1').name, '测试群1')
    assert.equal(group(board.targets, '2').name, '测试群2')
    assert.equal(group(board.targets, '3').name, '3')
    assert.equal(group(board.targets, '4').name, '已知名称')
    assert.equal(group(board.targets, '5'), undefined)
    assert.equal(board.targets.find((row) => row.type === 'private').name, '1')
    assert.equal((await engine.service.get('channel', { ...scope, id: '2' }))[0].name, '测试群2')
    await directory.setNickname({ ...scope, kind: 'group', id: '1' }, '备注')
    const notice = chatNotice({
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'group_name',
      group_id: '1',
      name_new: '改名后',
    })
    assert.equal(notice.action, 'group-name')
    await directory.observeChannelName(scope, notice.type, notice.channelId, notice.value)
    await directory.observe(scope, message('1', '   '))
    const fresh = await ctx.read()
    assert.equal(group(fresh.targets, '1').name, '改名后')
    assert.equal(calls.length, 3)

    const reply = Promise.withResolvers()
    const channelBot = {
      ...bots[1],
      getChannel: (id, kind) => {
        assert.equal(id, 'room3')
        assert.equal(kind, 'channel')
        return reply.promise
      },
    }
    const channelScope = { platform: channelBot.platform, botId: channelBot.id }
    const pending = directory.resolveChannelName(channelBot, 'channel', 'room3')
    await directory.observe(channelScope, {
      type: 'channel',
      channelId: 'room3',
      channelName: '新频道名',
      userId: '8',
    })
    reply.resolve({ type: 'text', id: 'room3', name: '旧频道名' })
    await pending
    const channelRows = directory.list(
      'channels',
      channelScope.platform,
      channelScope.botId,
      '',
      10,
      0,
    )
    assert.equal(channelRows.rows[0].name, '新频道名')
    await engine.close()
    engine = await startDatabase(backend, legacy, directory)
    bot.markOffline()
    const offline = await ctx.read()
    assert.equal(group(offline.targets, '2').name, '测试群2')
    assert.equal(group(offline.targets, '1').key, group(board.targets, '1').key)
    const first = directory.list('channels', 'qq', scope.botId, '改名后', 10, 0).rows[0]
    assert.equal(first.nickname, '备注')
    assert.equal(directory.list('channels', 'qq', 'other', '', 10, 0).rows[0].name, '其他机器人')
    assert.equal(calls.length, 3)
  })

  test('引用播报仅退当前账号会话的精确来源，支持多段、重启、同名、过期和重新订阅', async (t) => {
    const { ctx, bots, origin, start, gate } = fixture(t)
    const bot = bots[0]
    let binding = 'old'
    const entries = () =>
      ['1', '2'].map((id) => ({
        id: 'steam:' + id,
        name: '阿蓝',
        origins: [{ ...origin, binding: id === '1' ? binding : 'second' }],
      }))
    const cancelled = []
    const source = {
      name: 'Steam',
      features: entries,
      cancel: async (r) => {
        assert.ok(r.valid())
        cancelled.push([r.feature, r.target.id, r.binding])
        return { ok: true, message: '已取消' }
      },
    }
    const plugin = 'players'
    ctx.api.register(plugin, source)
    let mid = 0
    bot.sendMessage = async () => ['first' + ++mid, { message_id: 'last' + mid }]
    const publish = (id) =>
      ctx.api.publish(plugin, {
        feature: 'steam:' + id,
        key: 'e' + id,
        source: origin,
        content: '开始玩 CS2',
      })
    await publish('1')
    await publish('2')
    start()
    ctx.api.register(plugin, source)
    const quote = ctx.events['chat/quote-source']
    assert.match(
      quote({ target: origin, selfId: '100', messageId: 'last1' }).text,
      /subscriptions\(actions=cancel\)/,
    )
    assert.equal(quote({ target: origin, selfId: '101', messageId: 'last1' }), undefined)
    let replyId = 'last1'
    const turn = {
      target: origin,
      session: { bot, platformTurn: true, authority: 2 },
      selfId: '100',
      sourceMessage: (id) =>
        id === 'request'
          ? { replyId, userId: 'B', text: '别再播这个人的了', authority: 2 }
          : undefined,
    }
    const call = (name, args = {}) =>
      ctx
        .tools(turn)
        .find((x) => x.name === 'subscription_' + name)
        .execute({ messageId: 'request', ...args })
    for (const m of [
      { user: { id: 'B' }, roles: ['admin'] },
      { user: { id: 'A' }, roles: ['owner'] },
      null,
    ]) {
      bot.getGuildMember = async () => m
      assert.equal((await call('cancel')).ok, false)
    }
    bot.getGuildMember = async (group, user) => {
      assert.equal(group, '1')
      return { user: { id: user }, roles: ['owner'] }
    }
    const list = await call('records', { mode: 'recent' })
    assert.equal(list.quoted.feature, 'steam:1')
    assert.equal(list.rows.length, 2)
    assert.equal(list.rows[0].feature, 'steam:2')
    assert.equal((await call('cancel', { ref: list.rows[0].ref })).ok, false)
    assert.equal((await call('cancel', { messageId: 'last1' })).ok, false)
    assert.equal((await call('cancel', { groupId: 'other' })).ok, false)
    assert.ok((await call('cancel')).ok)
    binding = 'new'
    assert.equal((await call('cancel')).ok, false)
    replyId = 'unknown'
    assert.equal((await call('cancel', { ref: list.rows[0].ref })).ok, false)
    replyId = undefined
    assert.equal((await call('cancel')).ok, false)
    assert.ok((await call('cancel', { ref: list.rows[0].ref })).ok)
    assert.deepEqual(cancelled, [
      ['steam:1', '1', 'old'],
      ['steam:2', '1', 'second'],
    ])
    const now = Date.now()
    t.mock.method(Date, 'now', () => now + 31 * 86400000)
    replyId = 'first2'
    assert.equal((await call('cancel')).ok, false)
    assert.equal((await call('records', { mode: 'recent' })).total, 0)
    gate.groups = []
    assert.equal((await call('records')).ok, false)
  })

  test('按同一来源和事件只抽一次，重启后不补发给其他群，全部模式逐个送达', async (t) => {
    const { ctx, gate, origin, delivered, send, off, plugin } = fixture(t)
    off()
    gate.groups.push({ platform: 'qq', id: '2' })
    const rows = ['1', '2', '3'].map((id) => ({ ...origin, id, binding: 'g' + id, mode: 'one' }))
    const register = () =>
      ctx.api.register(plugin, {
        name: '动态',
        features: [{ id: 'feed', name: '动态' }],
        origins: () => rows,
      })
    register()
    const publish = (event, list = rows) =>
      Promise.all(
        list.map((source) =>
          send(event, {
            source,
            distribution: { event, candidates: list.map((r) => r.binding) },
          }),
        ),
      )
    assert.equal((await send('no-batch', { source: rows[0] })).ok, false)
    const result = await publish('video')
    assert.deepEqual(
      result.map((r) => r.ok),
      [true, true, false],
    )
    assert.equal(result.flatMap((r) => r.receipts).length, 1)
    assert.equal(delivered.length, 1)
    apply(ctx)
    register()
    await publish('video', rows.slice().reverse())
    assert.equal(delivered.length, 1)
    await publish('specific', [rows[1]])
    assert.deepEqual(delivered[1], ['qq', '2'])
    for (const row of rows) row.mode = 'all'
    await publish('next')
    assert.deepEqual(delivered.slice(2), [
      ['qq', '1'],
      ['qq', '2'],
    ])
  })
}
