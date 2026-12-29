import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply as applyOwnerCommands } from '../../packages/modules/owner-commands/index.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { openDatabase } from '../../packages/modules/database/transfer.ts'
import { inboundOf } from '../../packages/adapters/qq/qq-official/src/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'
import { h } from '../../src/core/message/element/element.ts'
import { createTransport } from '../../packages/app/runtime/transport.ts'
import {
  defaultInboundAccess,
  listMembership,
} from '../../src/chat/inbound/filter/global-access.ts'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'

test('主人命令默认只开放 inspect，保留显式关闭设置', async () => {
  const { Config } = await import('../../packages/modules/owner-commands/index.ts')
  const { schemaDefaults, validateSchema } = await import('../../src/core/config/shape/schema.ts')
  const defaults = schemaDefaults(Config)
  assert.deepEqual(defaults, { help: false, inspect: true, state: false, mood: false })
  assert.equal(validateSchema(Config, { ...defaults, inspect: false }).value.inspect, false)
})

async function makeOwnerHarness(t, settings = {}, source = 'builtin') {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-owner-command-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  let cfg = structuredClone({
    ...DEFAULTS,
    enabled: true,
    owners: [
      { platform: 'qq', botId: 'bot-1', userId: 'owner-openid', role: 5 },
      { platform: 'qq', botId: 'bot-1', userId: 'admin', role: 4 },
      { platform: 'qq', botId: 'bot-2', userId: 'other-owner', role: 5 },
    ],
    inboundAccess: structuredClone(defaultInboundAccess),
  })
  const sent = []
  const bot = {
    id: 'bot-1',
    platform: 'qq',
    selfId: 'bot-self-1',
    status: 'online',
    async sendGroupMessage(channelId, content) {
      sent.push({ kind: 'group', channelId, content })
    },
    async sendPrivateMessage(userId, content) {
      sent.push({ kind: 'private', userId, content })
    },
    async sendMessage(channelId, content) {
      sent.push({ kind: 'group', channelId, content })
    },
  }
  const identity = join(root, 'identity.sqlite')
  const directory = createIdentityDirectory(
    () => identity,
    () => cfg,
  )
  const db = await openDatabase({ path: join(root, 'app.sqlite') }, identity, directory)
  const events = []
  const transport = createTransport({
    directory,
    getConfig: () => cfg,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    speak: async () => '',
    emit(name) {
      events.push(name)
    },
    hasListeners: () => false,
    emitAsync: async () => {},
    sendEvents: { emit() {}, emitAsync: async () => {} },
    beforeMessage: () => false,
    beforeEvent: () => {},
    respond: async () => events.push('llm'),
  })
  const offs = []
  const api = {
    id: 'owner-commands',
    source,
    version: '1.0.0',
    apiVersion: 3,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    core: {},
    dsh: {},
    settings: () => settings,
    saveSettings: () => ({}),
    setConfig: (patch) => {
      cfg = typeof patch === 'function' ? patch(cfg) : { ...cfg, ...patch }
    },
    config: () => cfg,
    use: () => null,
    lazy: () => ({}),
    has: () => false,
    defineTool: (s) => s,
    tool: () => () => {},
    toolSummary: () => () => {},
    on: () => () => {},
    emit() {},
    every: () => () => {},
    later: () => () => {},
    onDispose: (fn) => {
      offs.push(fn)
      return () => {}
    },
    context: () => () => {},
    rule: () => () => {},
    tempDir: () => '',
    dataDir: () => '',
    proactive: {},
    ask: async () => {},
    think: async () => '',
    thinkCooldown: () => null,
    chatLog: {},
    http: {
      body: async () => ({}),
      raw: async () => Buffer.alloc(0),
      query: () => ({}),
      send() {},
    },
    media: { download: async () => Buffer.alloc(0) },
    turnFromOwner: () => false,
    text: {},
    route: () => () => {},
  }
  const ctx = await createPluginContext(api, {
    pipeline: transport.pipeline,
    rootConfig: () => cfg,
  })
  applyOwnerCommands(ctx)
  t.after(async () => {
    transport.closeQuoteHistory()
    for (const fn of offs) await fn()
    await db.close()
    directory.close()
  })
  return { bot, sent, events, transport, directory, getConfig: () => cfg }
}

test('主人专属群黑白名单 4 指令：未加白 OpenID 群放行、@触发与非主人静默忽略', async (t) => {
  const env = await makeOwnerHarness(t)

  const groupId = 'openid-group-9f8e7d'
  assert.equal(
    listMembership(env.getConfig().inboundAccess, env.bot, {
      type: 'group',
      channelId: groupId,
      userId: 'guest-1',
    }),
    'ordinary',
  )

  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'guest-1',
    content: '将此群添加至白名单',
  })
  assert.equal(env.sent.length, 0)
  assert.equal(env.getConfig().inboundAccess.groups.length, 0)

  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'owner-openid',
    content: '将此群添加至白名单',
    elements: [h.at('bot-self-1'), h.text(' 将此群添加至白名单')],
  })
  assert.equal(env.sent.length, 1)
  assert.match(String(env.sent[0].content), /已将此群添加至白名单/)
  assert.equal(
    listMembership(env.getConfig().inboundAccess, env.bot, {
      type: 'group',
      channelId: groupId,
      userId: 'guest-1',
    }),
    'whitelisted',
  )

  const guestResult = await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'guest-1',
    content: '将此群移出白名单',
  })
  assert.equal(guestResult?.by, 'command')
  assert.equal(env.sent.length, 1)
  assert.equal(env.getConfig().inboundAccess.groups.length, 1)

  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'owner-openid',
    content: '将此群添加至黑名单',
  })
  assert.match(String(env.sent.at(-1).content), /已将此群添加至黑名单/)
  assert.equal(
    listMembership(env.getConfig().inboundAccess, env.bot, {
      type: 'group',
      channelId: groupId,
      userId: 'guest-1',
    }),
    'blacklisted',
  )

  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'owner-openid',
    content: '/将此群移出黑名单',
  })
  assert.match(String(env.sent.at(-1).content), /已将此群移出黑名单/)
  assert.equal(
    listMembership(env.getConfig().inboundAccess, env.bot, {
      type: 'group',
      channelId: groupId,
      userId: 'guest-1',
    }),
    'whitelisted',
  )

  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: groupId,
    userId: 'owner-openid',
    content: '将此群移出白名单',
  })
  assert.match(String(env.sent.at(-1).content), /已将此群移出白名单/)
  assert.equal(env.getConfig().inboundAccess.groups.length, 0)
})

test('主人黑白名单指令在私聊中提示需在群聊使用', async (t) => {
  const env = await makeOwnerHarness(t)
  env.getConfig().inboundAccess.privateUsers.push({
    platform: 'qq',
    botId: 'bot-1',
    id: 'owner-openid',
  })
  await env.transport.dispatchInbound(env.bot, {
    type: 'private',
    channelId: 'owner-openid',
    userId: 'owner-openid',
    content: '/将此群添加至白名单',
  })
  assert.equal(env.sent.length, 1)
  assert.match(String(env.sent[0].content), /仅可在群聊中使用/)
})

test('QQ 官方群事件按当前机器人鉴权，主人可先查询 OpenID 再放行', async (t) => {
  const env = await makeOwnerHarness(t, { inspect: true, help: true, state: true, mood: true })
  const group = 'G_F9aaa-887'
  const send = (content, userId = 'owner-openid', bot = env.bot) =>
    env.transport.dispatchInbound(
      bot,
      inboundOf('GROUP_AT_MESSAGE_CREATE', {
        group_openid: group,
        author: { member_openid: userId },
        content,
      }),
      true,
    )
  const { pipeline } = env.transport
  pipeline.use(() => env.events.push('middleware'))
  pipeline.command('other', () => env.events.push('other'), {
    module: 'community',
    builtinOwnerCommand: true,
    filter: () => {
      env.events.push('other-filter')
      return true
    },
  })
  env.getConfig().middlewareAfterCommand = true
  await send('/inspect', 'admin')
  assert.match(env.sent.pop().content, /用户 ID：admin/)
  await send('/inspect', 'guest')
  await send('/inspect', 'owner-openid', { ...env.bot, id: 'bot-2' })
  await send('/other')
  await send('普通消息')
  assert.deepEqual(env.sent, [])
  assert.equal((await send('/inspect'))?.by, 'command')
  assert.match(env.sent[0].content, /频道 ID：G_F9aaa-887/)
  assert.match(env.sent[0].content, /用户 ID：owner-openid/)
  await send('/help')
  assert.match(env.sent[1].content, /inspect/)
  assert.doesNotMatch(env.sent[1].content, /other/)
  await send('/state')
  await send('/mood')
  assert.equal(env.sent.length, 4)
  assert.deepEqual(env.getConfig().inboundAccess.groups, [])
  await send('/将此群添加至白名单')
  assert.deepEqual(env.getConfig().inboundAccess.groups, [
    { platform: 'qq', botId: 'bot-1', id: group },
  ])
  assert.deepEqual(env.events, [])
})

test('跨平台频道和未放行私聊遵守指令前缀、别名和用户封禁，高权限免冷却', async (t) => {
  const env = await makeOwnerHarness(t, { inspect: true })
  const bot = { ...env.bot, platform: 'example' }
  const cfg = env.getConfig()
  const userId = 'local-owner'
  cfg.owners.push({ platform: bot.platform, botId: bot.id, userId, role: 5 })
  cfg.commandPrefixes = ['!']
  cfg.commands = { inspect: { aliases: ['查ID'], disabledNames: ['inspect'], authorities: [4] } }
  const send = (content, type = 'channel') =>
    env.transport.dispatchInbound(bot, {
      type,
      channelId: type === 'private' ? userId : 'channel-A',
      userId,
      content,
    })
  await send('!查ID')
  assert.match(env.sent.pop().content, /频道 ID：channel-A/)
  cfg.commands.inspect.authorities = [5]
  await send('!inspect')
  await send('/查ID')
  await send('!help')
  assert.equal(env.sent.length, 0)
  await send('!查ID', 'private')
  assert.equal(env.sent[0].kind, 'private')
  cfg.inboundAccess.blockedGroups = [
    { platform: bot.platform, botId: bot.id, id: 'channel-A', enforced: true },
  ]
  cfg.inboundAccess.blockedUsers = [
    { platform: bot.platform, botId: bot.id, id: userId, channels: ['channel-A'], enforced: true },
  ]
  await send('!将此群移出黑名单')
  assert.equal(cfg.inboundAccess.blockedGroups.length, 1)
  assert.equal(env.sent.length, 1)
  cfg.inboundAccess.blockedUsers = []
  cfg.commands.inspect.cooldownSec = 60
  await send('!查ID')
  await send('!查ID')
  assert.equal(env.sent.length, 3)
  assert.match(env.sent[2].content, /频道 ID：channel-A/)
  assert.deepEqual(env.events, [])
})

test('同名外部插件不能获得内置主人命令的白名单例外', async (t) => {
  const env = await makeOwnerHarness(t, { inspect: true }, 'user')
  for (const content of ['/inspect', '将此群添加至白名单']) {
    await env.transport.dispatchInbound(env.bot, {
      type: 'group',
      channelId: 'room',
      userId: 'owner-openid',
      content,
    })
  }
  assert.deepEqual(env.getConfig().inboundAccess.groups, [])
  assert.deepEqual(env.sent, [])
})

test('等待身份记录写入期间撤销主人身份，不执行已匹配的指令', async (t) => {
  const env = await makeOwnerHarness(t)
  const observe = env.directory.observe
  env.directory.observe = async (...args) => {
    const level = await observe(...args)
    env.getConfig().owners[0].role = 4
    return level
  }
  await env.transport.dispatchInbound(env.bot, {
    type: 'group',
    channelId: 'room',
    userId: 'owner-openid',
    content: '将此群添加至白名单',
  })
  assert.deepEqual(env.getConfig().inboundAccess.groups, [])
  assert.deepEqual(env.sent, [])
})
