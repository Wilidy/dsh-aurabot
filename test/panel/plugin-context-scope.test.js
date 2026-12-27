import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wrapAdapterBot } from '../../src/core/bot/instance/bot.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { createBotsAccessor, BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { createPluginJournal } from '../../packages/app/runtime/journal.ts'
import { Pipeline } from '../../src/core/pipeline/index.ts'

function fakeBot(id, platform = 'qq') {
  return {
    id,
    platform,
    selfId: id,
    status: 'online',
    sends: [],
    async sendMessage(channelId, content) {
      this.sends.push(['channel', channelId, content])
      return { ok: true }
    },
    async sendPrivateMessage(userId, content) {
      this.sends.push(['private', userId, content])
      return { ok: true }
    },
    supports: () => true,
  }
}

async function contextWith(bots, extras = {}) {
  const api = { onDispose: () => () => {}, settings: () => ({}), on: () => () => {} }
  const pipeline = new Pipeline()
  return { ctx: await createPluginContext(api, { bots, pipeline, ...extras }), pipeline }
}

test('ctx.bots 支持下标、按实例查询和列举，根和子上下文只公开复数入口', async () => {
  const registry = new BotRegistry()
  const first = fakeBot('1001')
  const second = fakeBot('1002')
  registry.add(first)
  registry.add(second)
  const { ctx } = await contextWith(createBotsAccessor(registry))

  assert.equal('bot' in ctx, false)
  assert.equal('bot' in ctx.platform('qq'), false)
  assert.equal(ctx.bots[0].id, '1001')
  assert.equal(ctx.bots.get('1002').id, '1002')
  assert.equal(ctx.bots.get('404'), undefined)
  assert.deepEqual(
    ctx.bots.list().map((bot) => bot.id),
    ['1001', '1002'],
  )
})

test('ctx.bots 数组查询按当前平台与登录号查找，跟随账号替换', async () => {
  const registry = new BotRegistry()
  const first = fakeBot('instance-a', 'nextchat')
  first.selfId = 'login'
  registry.add(first)
  registry.add({ ...first, platform: 'qq' })
  const { ctx } = await contextWith(createBotsAccessor(registry))
  const scoped = ctx.platform('nextchat').bots
  const matches = (b) => b.platform === 'nextchat' && b.selfId === 'login'
  assert.equal(ctx.bots.find(matches), ctx.bots.get(first.id, first.platform))
  assert.equal(scoped.find(matches), scoped[0])
  assert.deepEqual(
    scoped.map((b) => b.platform),
    ['nextchat', 'qq'],
  )
  assert.equal(scoped.find((b) => b.platform === 'qq').platform, 'qq')
  const find = scoped.find.bind(scoped)
  registry.remove(first)
  assert.equal(find(matches), undefined)
  registry.add({ ...first, id: 'instance-b' })
  assert.equal(find(matches).id, 'instance-b')
})

test('ctx.bots resolves scoped indices and platform login keys', async () => {
  const registry = new BotRegistry()
  const { ctx } = await contextWith(createBotsAccessor(registry))
  const scoped = ctx.platform('nextchat')
  assert.equal(scoped.bots[0], undefined)
  const make = (platform, id, selfId, status) =>
    wrapAdapterBot(
      {
        ...fakeBot(id, platform),
        selfId,
        status,
        user: { id: selfId, name: id, nick: 'nick', avatar: 'pic' },
      },
      { allowed: () => true, log: assert.fail },
    )
  registry.add(make('other', 'hidden', '42', 'online'))
  const first = make('nextchat', 'first', '42', 'offline')
  registry.add(first)
  registry.add(make('nextchat', 'second', '43', 'online'))

  assert.equal(scoped.bots, ctx.bots)
  const bot = scoped.bots[1]
  assert.equal(
    bot,
    scoped.bots.find((b) => b.platform === 'nextchat' && b.selfId === '42'),
  )
  assert.equal(bot, scoped.bots[bot.sid])
  assert.equal(bot, scoped.bots['nextchat:42'])
  assert.equal(bot, scoped.bots.get('first', 'nextchat'))
  assert.equal(scoped.bots.find((b) => b.status === 'online').id, 'hidden')
  assert.equal(scoped.bots['other:42'].id, 'hidden')
  assert.deepEqual(
    [bot.selfId, bot.userId, bot.sid, bot.name, bot.user.name, bot.nick, bot.avatar, bot.isActive],
    ['42', '42', 'nextchat:42', 'first', 'first', 'nick', 'pic', false],
  )
  registry.remove(first)
  assert.equal(scoped.bots[1].name, 'second')
  assert.equal(scoped.bots[bot.sid], undefined)
})

test('a context with a single fallback bot also supports scoped index access', async () => {
  const fallback = fakeBot('42', 'nextchat')
  const { ctx } = await contextWith(undefined, { bot: fallback })
  assert.equal(ctx.bots[0].selfId, '42')
  assert.equal(ctx.platform('qq').bots[0], ctx.bots[0])
  await ctx.bots[0].sendPrivateMessage('room', 'ok')
  assert.deepEqual(fallback.sends, [['private', 'room', 'ok']])
})

test('ctx.broadcast 按 Target 逐个发，单条失败不影响其它条', async () => {
  const registry = new BotRegistry()
  const qq = fakeBot('1001', 'qq')
  registry.add(qq)
  const { ctx } = await contextWith(createBotsAccessor(registry))

  const results = await ctx.broadcastTo(
    [
      { platform: 'qq', botId: '1001', type: 'group', id: '555' },
      { platform: 'qq', botId: '1001', type: 'private', id: '777' },
      { platform: 'discord', botId: 'x', type: 'group', id: '1' },
    ],
    'hello',
  )

  assert.equal(results[0].ok, true)
  assert.equal(results[1].ok, true)
  assert.equal(results[2].ok, false)
  assert.match(results[2].error, /没有可用的「discord」机器人/)
  assert.deepEqual(
    qq.sends.map((item) => item.slice(0, 2)),
    [
      ['channel', '555'],
      ['private', '777'],
    ],
  )
})

test('ctx.platform 只收本平台的消息，指令不匹配时继续往下走', async () => {
  const { ctx, pipeline } = await contextWith(undefined)
  ctx.platform('qq').command('ping', async () => 'qq-pong')
  pipeline.onLlm(async () => 'llm')

  const qq = await pipeline.dispatch({ content: '/ping', bot: { platform: 'qq' }, type: 'group' })
  assert.equal(qq.by, 'command')

  const discord = await pipeline.dispatch({
    content: '/ping',
    bot: { platform: 'discord' },
    type: 'group',
  })
  assert.equal(discord.by, 'llm')
})

test('同 ID 的 Bot 按平台定位，指定实例缺失时广播不会改投其他号', async () => {
  const registry = new BotRegistry()
  const telegram = fakeBot('42', 'telegram')
  const discord = fakeBot('42', 'discord')
  registry.add(telegram)
  registry.add(discord)
  const { ctx } = await contextWith(createBotsAccessor(registry))
  const target = { platform: 'discord', botId: '42', type: 'channel', id: 'channel' }
  assert.equal(ctx.bots.get('42'), undefined)
  assert.equal(ctx.bots['discord:42'], ctx.bots.get('42', 'discord'))
  assert.equal(ctx.platform('telegram').bots.get('42'), undefined)
  assert.deepEqual(
    (await ctx.broadcastTo([target, { ...target, botId: 'missing' }], 'hello')).map(
      (result) => result.ok,
    ),
    [true, false],
  )
  assert.equal((await ctx.platform('telegram').broadcastTo([target], 'hello'))[0].ok, false)
  assert.equal(telegram.sends.length, 0)
  assert.equal(discord.sends.length, 1)
})

test('平台日流水只返回指定实例，遗忘行不可读', async () => {
  const rows = [
    { chatId: 'private:1#qq/adapter-onebot', t: 1, who: '用户', text: '旧记录' },
    { chatId: 'private:1#qq/adapter-onebot', t: 2, who: '用户', text: '已忘记', forgottenAt: 3 },
  ]
  const log = createPluginJournal({
    readChatLog: async () => rows,
    logChat(chatId, who, text, uid) {
      rows.push({ chatId, t: 4, who, text, uid })
      return true
    },
  })
  const primary = { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: '1' }
  const secondary = { ...primary, botId: 'other:account' }
  const day = '2026-11-27'
  assert.equal(await log.append(secondary, '用户', '另一个账号', '1'), true)
  assert.deepEqual(
    (await log.read(primary, day)).map((row) => row.text),
    ['旧记录'],
  )
  assert.deepEqual(await log.read(secondary, day), [
    { target: secondary, t: 4, who: '用户', text: '另一个账号', userId: '1' },
  ])
  assert.deepEqual(await log.read({ ...secondary, platform: 'discord' }, day), [])
})

test('多账号投递保留元素，拒绝无类型目标、离线账号与作用域外目标', async () => {
  const registry = new BotRegistry()
  const active = fakeBot('alice', 'matrix'),
    offline = { ...fakeBot('bob', 'matrix'), status: 'offline' }
  registry.add(active)
  registry.add(offline)
  const { ctx } = await contextWith(createBotsAccessor(registry))
  const target = { platform: 'matrix', botId: 'alice', type: 'channel', id: '!1:example' }
  const tree = [{ type: 'img', attrs: { src: 'fixture' } }]
  assert.equal('sendTo' in ctx, false)
  await ctx.bots.get('alice', 'matrix').sendMessage(target.id, tree)
  assert.deepEqual(active.sends, [['channel', '!1:example', tree]])
  await assert.rejects(ctx.bots.get('bob', 'matrix').sendMessage(target.id, 'x'), /没有可用/)
  await ctx.private().bots.get('alice', 'matrix').sendMessage(target.id, 'x')
  assert.equal(active.sends.length, 2)
  assert.equal(offline.sends.length, 0)
})

test('ctx.guild / ctx.private 收窄会话类型，中间件不放行时直接 next', async () => {
  const { ctx, pipeline } = await contextWith(undefined)
  const hits = []
  ctx.private().middleware(
    async () => {
      hits.push('private')
    },
    { name: 'only-private' },
  )
  ctx.guild('900').middleware(
    async () => {
      hits.push('guild-900')
    },
    { name: 'guild-900' },
  )
  pipeline.onLlm(async () => 'llm')

  await pipeline.dispatch({ content: 'a', type: 'private' })
  await pipeline.dispatch({ content: 'b', type: 'group', channelId: '900' })
  await pipeline.dispatch({ content: 'c', type: 'group', channelId: '901' })
  assert.deepEqual(hits, ['private', 'guild-900'])
})

test('ctx.platform 过滤会话并共享机器人集合', async () => {
  const registry = new BotRegistry()
  registry.add(fakeBot('1001', 'qq'))
  registry.add(fakeBot('2002', 'discord'))
  const { ctx } = await contextWith(createBotsAccessor(registry))

  assert.deepEqual(
    ctx
      .platform('discord')
      .bots.list()
      .map((bot) => bot.id),
    ['1001', '2002'],
  )
  assert.equal(ctx.platform('discord').bots.get('1001').platform, 'qq')
})

test('ctx.root.config 每次读都是最新值，不是加载时快照', async () => {
  let config = { enabled: false }
  const { ctx } = await contextWith(undefined, { rootConfig: () => config })
  assert.equal(ctx.root.config.enabled, false)
  config = { enabled: true }
  assert.equal(ctx.root.config.enabled, true)
})

test('ctx.emit 转给模块总线', async () => {
  const events = []
  const api = { emit: (event, ...args) => events.push([event, ...args]), onDispose: () => () => {} }
  const ctx = await createPluginContext(api)
  ctx.emit('my-event', 1, 2)
  assert.deepEqual(events, [['my-event', 1, 2]])
})

test('scoped contexts retain global bot native methods and broadcast', async () => {
  const raw = fakeBot('a', 'demo')
  raw.internal = { 发朋友圈: async ({ text }) => text }
  const registry = new BotRegistry()
  registry.add(wrapAdapterBot(raw, { allowed: () => true, log: assert.fail }))
  const { ctx } = await contextWith(createBotsAccessor(registry))
  const bot = ctx.platform('demo').bots.get('a')
  assert.equal(await bot.internal.发朋友圈({ text: 'hi' }), 'hi')
  await ctx.private().bots.get('a').broadcast(['group'], 'ok')
  assert.deepEqual(raw.sends, [['channel', 'group', 'ok']])
})
