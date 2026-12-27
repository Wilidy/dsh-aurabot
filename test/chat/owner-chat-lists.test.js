import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../packages/modules/database/transfer.ts'
import { createTransport } from '../../packages/app/runtime/transport.ts'
import { createOwnerPairing } from '../../src/core/bot/owner-pairing.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { normalize } from '../../src/core/config/index.ts'
import { apply as chatTools } from '../../packages/modules/chat-tools/index.ts'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { cleanupDir } from '../helpers/cleanup.js'

test('真实入站管线用同一份名单处理绑定、跨会话授权、黑名单和权限撤销', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-lists-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let cfg = normalize({ enabled: true, whitelistLevel: 'all' })
  const save = (next) => {
    cfg = normalize(next)
  }
  const directory = createIdentityDirectory(
    () => join(dir, 'identity.sqlite'),
    () => cfg,
  )
  const runtime = await openDatabase(
    { path: join(dir, 'app.sqlite') },
    join(dir, 'identity.sqlite'),
    directory,
  )
  const pairing = createOwnerPairing(() => cfg, save)
  const bot = {
    platform: 'alpha',
    id: 'bot',
    selfId: 'self',
    status: 'online',
    async sendPrivateMessage() {},
    async getUserList() {
      return [{ nick: '小明', user: { id: 'guest' } }]
    },
  }
  const other = { ...bot, id: 'other' }
  let build,
    calls = 0,
    tools,
    senders
  chatTools({
    tool: (fn) => {
      build = fn
    },
    bots: { get: () => bot, list: () => [bot] },
    chat: { available: true },
    root: {
      get config() {
        return cfg
      },
      update(fn) {
        save(fn(cfg))
      },
    },
    require: () => directory,
  })
  const warnings = []
  const transport = createTransport({
    getConfig: () => cfg,
    directory,
    pairing,
    beforeMessage() {},
    emit() {},
    hasListeners: () => false,
    log: {
      warn(...args) {
        warnings.push(args.join(' '))
      },
      error(...msg) {
        throw Error(msg.join(' '))
      },
    },
    async respond(session) {
      calls++
      senders = [session.userId]
      tools = build({
        chat: { kind: session.type, userId: session.userId },
        target: session.target,
        sessionId: 's',
        session,
        actors: () => senders,
      })
    },
  })
  t.after(async () => {
    await runtime.close()
    transport.closeQuoteHistory()
    directory.close()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  const send = async (type, id, sender, account = bot, content = 'hi') => {
    const before = calls
    await transport.dispatchInbound(account, { type, channelId: id, userId: sender, content }, true)
    return calls !== before
  }
  const pm = (sender) => send('private', sender, sender)
  const group = (sender) => send('group', 'room', sender)
  const tool = (name) =>
    tools.find((item) => item.name === name || item.name === `aura-tool-${name}`)
  const allow = (kind, id, action = 'add') => tool('chat_whitelist').execute({ action, kind, id })
  const block = (kind, id, action = 'add') => tool('chat_blacklist').execute({ action, kind, id })
  assert.equal(await pm('boss'), false)
  const replaced = pairing.issue('alpha', 'bot', 'self').code
  pairing.issue('alpha', 'bot', 'self')
  await send('private', 'boss', 'boss', bot, '私聊正文 ' + replaced)
  const rejected = warnings.pop()
  assert.match(rejected, /alpha\/bot.*绑定主人未通过/)
  assert.ok(!rejected.includes(replaced) && !rejected.includes('私聊正文'))
  assert.equal(cfg.owners.length, 0)
  await send('private', 'boss', 'boss', bot, '请绑定 **' + pairing.issue('alpha', 'bot', 'self').code + '** 谢谢')
  assert.equal(await group('boss'), false)
  assert.equal(await pm('guest'), false)
  const mention = (userId) =>
    transport.dispatchInbound(
      bot,
      {
        type: 'group',
        channelId: 'room',
        userId,
        elements: [
          { type: 'at', attrs: { id: 'self' } },
          { type: 'text', attrs: { content: '还在吗？' } },
        ],
      },
      true,
    )
  assert.match(warnings[0], /请先使用验证码绑定主人/)
  assert.match(warnings[1], /未加入当前机器人的私聊白名单/)
  warnings.splice(0, 2)
  await mention('guest')
  assert.equal(warnings.length, 0)
  await mention('boss')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /白名单.*room.*boss.*还在吗/)
  assert.equal(calls, 0)
  assert.equal(await pm('boss'), true)
  assert.equal((await allow('group', 'BV：*')).ok, true)
  assert.equal(await send('channel', 'BV：123', 'guest'), true)
  assert.equal(await pm('BV：123'), false)
  assert.equal(await pm('boss'), true)
  assert.equal((await allow('private', 'BV：*')).ok, false)
  assert.equal((await block('group', 'BV：*')).ok, false)
  assert.equal((await allow('group', 'BV：*', 'remove')).ok, true)
  assert.equal(await send('channel', 'BV：123', 'guest'), false)
  assert.equal((await allow('group', 'room')).ok, true)
  assert.equal((await allow('group', 'room')).message, '这个群已经在白名单里了。')
  assert.equal(cfg.inboundAccess.groups.length, 1)
  assert.equal(await group('boss'), true)
  const members = bot.getUserList
  bot.getUserList = async () => [
    { nick: '小明', user: { id: 'u1' } },
    { nick: '小明', user: { id: 'u2' } },
  ]
  assert.equal(
    (await tool('chat_whitelist').execute({ action: 'add', kind: 'private', member_name: '小明' }))
      .ok,
    false,
  )
  assert.equal(await pm('u1'), false)
  bot.getUserList = members
  const byName = await tool('chat_whitelist').execute({
    action: 'add',
    kind: 'private',
    member_name: '小明',
  })
  assert.equal(byName.ok, true)
  const otherGroup = await allow('group', '123456')
  assert.equal(otherGroup.ok, true)
  assert.doesNotMatch(JSON.stringify(otherGroup), /123456|room/)
  const scope = { platform: 'alpha', botId: 'bot' }
  await directory.authorize(scope, { type: 'group', channelId: 'room', userId: 'boss' }, 'admin', 4)
  assert.equal(await pm('admin'), false)
  assert.match(warnings.at(-1), /白名单.*私聊 admin/)
  assert.doesNotMatch(warnings.at(-1), /hi/)
  const previousWarnings = warnings.length
  await transport.dispatchInbound(
    bot,
    {
      type: 'group',
      channelId: 'elsewhere',
      userId: 'admin',
      elements: [{ type: 'at', attrs: { id: 'guest' } }],
      content: '今天打游戏吗？',
    },
    true,
  )
  assert.equal(warnings.length, previousWarnings)
  await group('admin')
  assert.equal(tool('chat_whitelist'), undefined)
  assert.equal(tool('chat_blacklist'), undefined)
  const grant = tool('grant_user_authority')
  assert.ok(grant)
  assert.equal((await grant.execute({ user_id: 'guest', authority: 2 })).effective, 2)
  assert.equal(await pm('guest'), true)
  assert.equal(directory.authority(scope, { type: 'private', channelId: 'guest', userId: 'guest' }), 2)
  assert.equal(tool('grant_user_authority'), undefined)
  assert.equal((await grant.execute({ user_id: 'guest', authority: 3 })).ok, false)
  assert.equal(tool('chat_whitelist'), undefined)
  await group('boss')
  senders = ['boss', 'guest']
  assert.equal((await block('private', 'guest')).ok, false)
  senders = ['boss']
  assert.equal((await block('private', 'boss')).ok, false)
  assert.equal((await block('private', 'guest')).ok, true)
  cfg.permissions.level0 = ['chat']
  assert.equal(await pm('guest'), false)
  assert.equal(await group('guest'), false)
  cfg.permissions.level0 = []
  assert.equal((await block('private', 'guest', 'remove')).ok, true)
  assert.equal(await pm('guest'), true)
  await pm('boss')
  await directory.authorize(
    scope,
    { type: 'private', userId: 'boss', channelId: 'boss' },
    'guest',
    0,
  )
  assert.equal(await pm('guest'), false)
  cfg.permissions.level0 = ['commands']
  assert.equal(await pm('guest'), false)
  cfg.permissions.level0 = ['chat']
  assert.equal(await pm('guest'), true)
  assert.equal(tool('grant_user_authority'), undefined)
  assert.equal(tool('chat_whitelist'), undefined)
  assert.equal(await send('group', 'unlisted', 'guest'), false)
  cfg.permissions.level0 = []
  assert.equal(await pm('guest'), false)
  await pm('boss')
  assert.equal((await block('private', 'guest', 'remove')).ok, true)
  assert.equal(await pm('guest'), true)
  await pm('boss')
  assert.equal((await block('group', 'room')).ok, true)
  assert.equal(await group('boss'), false)
  assert.equal((await block('group', 'room', 'remove')).ok, true)
  await group('boss')
  const stale = tool('chat_whitelist')
  assert.equal((await allow('group', 'here', 'remove')).ok, true)
  assert.equal((await stale.execute({ action: 'add', kind: 'group', id: 'another' })).ok, false)
  assert.equal(await group('boss'), false)
  await send('private', 'boss', 'boss', other, pairing.issue('alpha', 'other', 'self').code)
  assert.equal(await send('private', 'guest', 'guest', other), false)
  assert.equal(await send('group', '123456', 'boss', other), false)
})

test('沙盒的 5 级账号可经已加载的插件管理名单，重载后仍生效', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-sandbox-lists-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  let host
  t.after(() => {
    host?.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  const { apply } = await import('../../packages/app/index.ts')
  const start = async () => {
    host = createFakeDsh({ brain: async () => '' })
    const app = apply(host.ctx)
    await app.ready
    for (
      let i = 0;
      i < 100 && !app.bots.list().some((b) => b.platform === 'sandbox' && b.status === 'online');
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 25))
    return app
  }
  const app = await start()
  assert.match(host.variables.get('aurabot_rules_private')(), /群里为什么没回.*白名单/)
  const target = { type: 'group', id: 'test-room', platform: 'sandbox', botId: 'sandbox-bot' }
  const session = { authority: 5 }
  const where = {
    target,
    chat: { kind: 'group', chatId: 'group:test-room#sandbox/sandbox-bot' },
    actors: () => ['admin'],
    session,
    sessionId: 'sandbox-test',
  }
  const whitelist = app.modules
    .buildTools(where)
    .find((row) => row.name === 'aura-tool-chat_whitelist')
  const panel = async () => (await host.call('/panel/config')).json().config.inboundAccess
  const save = async (inboundAccess, base) =>
    (
      await host.call('/save', { inboundAccess, _groupSettingsBase: { inboundAccess: base } })
    ).json()
  const initial = await panel()
  const manual = { platform: '*', id: 'manual-group' }
  assert.equal((await save({ ...initial, groups: [...initial.groups, manual] }, initial)).ok, true)
  const base = await panel()
  const add = (id) => whitelist.execute({ action: 'add', kind: 'group', id })
  assert.equal((await add(manual.id)).message, '这个群已经在白名单里了。')
  assert.deepEqual(await panel(), base)
  assert.equal((await add('chat-group')).ok, true)
  const updated = await panel()
  assert.ok(updated.groups.some((row) => row.id === 'chat-group' && row.botId === target.botId))
  assert.equal((await save(initial, base)).code, 'group_settings_conflict')
  assert.deepEqual(await panel(), updated)
  assert.equal((await save(initial, updated)).ok, true)
  assert.equal((await add('chat-group')).message, '已加入白名单。')
  const tool = app.modules.buildTools(where).find((row) => row.name === 'aura-tool-chat_blacklist')
  assert.ok(tool)
  assert.equal((await tool.execute({ action: 'add', kind: 'private', id: 'test-guest' })).ok, true)
  host.dispose()
  const restarted = await start()
  const directory = restarted.modules.services.get('identity-directory')
  const message = { type: 'group', channelId: 'test-room', userId: 'test-guest' }
  assert.equal(directory.authority(target, message), 0)
  const unblock = restarted.modules
    .buildTools(where)
    .find((row) => row.name === 'aura-tool-chat_blacklist')
  assert.equal(
    (await unblock.execute({ action: 'remove', kind: 'private', id: 'test-guest' })).ok,
    true,
  )
  assert.equal(directory.authority(target, message), 1)
})
