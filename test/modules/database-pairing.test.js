import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { createOwnerPairing } from '../../src/core/bot/owner-pairing.ts'
import { openDatabase } from '../../packages/modules/database/transfer.ts'
import { openIdentityGroups } from '../../packages/modules/database/store.ts'
import { apply as applyChatTools } from '../../packages/modules/chat-tools/index.ts'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

test('绑定码限本机签发的账号、单次使用；管理员可授权至四级且不能更换主人', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  let cfg = normalize({})
  const pair = createOwnerPairing(
    () => cfg,
    (next) => {
      cfg = normalize(next)
    },
  )
  const issue = () => pair.issue('qq', 'bot', 'account').code
  const redeem = (id, code) => pair.redeem('qq', 'bot', 'account', id, code)
  const expired = issue()
  t.mock.timers.tick(300001)
  assert.equal(redeem('other', expired), false)
  const first = issue()
  assert.equal(pair.redeem('qq', 'bot', 'other', 'boss', first), false)
  assert.equal(pair.redeem('tg', 'bot', 'account', 'boss', first), false)
  assert.equal(redeem('boss', first), true)
  assert.equal(redeem('other', first), false)
  assert.throws(issue, /已绑定主人/)
  assert.deepEqual(
    cfg.owners.map((row) => row.role),
    [5],
  )
  assert.deepEqual(
    cfg.inboundAccess.privateUsers.map((row) => row.id),
    ['boss'],
  )
  let changes = 0
  const identities = createIdentityDirectory(
    () => ':memory:',
    () => cfg,
    (owners) => {
      cfg = normalize({ ...cfg, owners })
    },
    () => changes++,
  )
  const runtime = await openDatabase({ path: ':memory:' }, ':memory:', identities)
  t.after(async () => {
    await runtime.close()
    identities.close()
  })
  const scope = { platform: 'qq', botId: 'bot' }
  const actor = { type: 'private', channelId: 'admin', userId: 'admin' }
  await identities.authorize(scope, { ...actor, userId: 'boss', channelId: 'boss' }, 'admin', 4)
  assert.deepEqual(
    cfg.inboundAccess.privateUsers.map((row) => row.id),
    ['boss'],
  )
  await identities.authorize(scope, actor, 'member', 0)
  assert.equal(identities.level({ ...scope, kind: 'user', id: 'member' }), 0)
  await assert.rejects(identities.authorize(scope, actor, 'admin', 1), /自己/)
  const before = changes
  await identities.authorize(scope, actor, 'member', 3)
  assert.equal(changes, before + 1, '权限落库后触发任务复核')
  assert.equal(identities.level({ ...scope, kind: 'user', id: 'member' }), 3)
  for (const level of [-1, 1.5, 5, 6])
    await assert.rejects(async () => identities.authorize(scope, actor, 'member', level))
  await assert.rejects(async () => identities.authorize(scope, actor, 'boss', 0))
  const tg = { platform: 'telegram', botId: 'second' }
  const user = { ...tg, kind: 'user', id: 'member' }
  const boss = { ...actor, userId: 'boss', channelId: 'boss' }
  let buildTools
  let actors = ['boss']
  const bot = { platform: 'qq', id: 'bot', status: 'online', selfId: 'self' }
  const bots = [bot, { platform: 'telegram', id: 'second' }, { platform: 'telegram', id: 'third' }]
  applyChatTools({
    tool: (builder) => {
      buildTools = builder
    },
    bots: { get: () => bot, list: () => bots },
    chat: { available: true },
    root: { config: cfg },
    require: () => identities,
  })
  cfg.inboundAccess.groups.push({ ...scope, id: 'room' })
  const session = { authority: 5 }
  const context = {
    chat: { kind: 'group', chatId: 'group:room#qq/bot' },
    target: { ...scope, type: 'group', id: 'room' },
    session,
    actors: () => actors,
  }
  const grant = buildTools(context).find((tool) => tool.name === 'aura-tool-grant_user_authority')
  bots.push({ platform: 'qq', id: 'another' })
  const local = await grant.execute({ user_id: 'neighbor', authority: 4 })
  assert.equal(local.ok, true)
  assert.equal(local.bot_id, scope.botId)
  assert.equal(identities.level({ ...scope, kind: 'user', id: 'neighbor' }), 4)
  assert.equal(identities.level({ ...scope, botId: 'another', kind: 'user', id: 'neighbor' }), 1)
  const args = { platform: 'telegram', user_id: 'member', authority: 4 }
  assert.equal((await grant.execute(args)).ok, false)
  actors = ['boss', 'guest']
  assert.equal((await grant.execute({ ...args, bot_id: 'second' })).ok, false)
  actors = ['boss']
  assert.equal((await grant.execute({ ...args, bot_id: 'second' })).ok, true)
  session.authority = 1
  assert.equal((await grant.execute({ ...args, bot_id: 'second' })).ok, false)
  assert.ok(!buildTools(context).some((tool) => tool.name === 'aura-tool-grant_user_authority'))
  assert.equal(identities.level(user), 4)
  await identities.authorize(scope, actor, 'member', 1, tg)
  assert.equal(identities.level(user), 1)
  await identities.authorize(scope, actor, 'member', 4, tg)
  await assert.rejects(async () => identities.authorize(scope, boss, 'member', 5, tg))
  await assert.rejects(identities.grantFromConsole(user, 5), /唯一主人/)
  assert.equal(identities.level(user), 4)
  await assert.rejects(async () => identities.remove(user))
  await assert.rejects(async () => identities.edit(user, '', null))
  await assert.rejects(async () => identities.setLevel(user, 0))
  const paired = { ...scope, kind: 'user', id: 'admin' }
  await assert.rejects(identities.grantFromConsole(paired, 5), /唯一主人/)
  assert.equal(identities.level(paired), 4)
  assert.equal(identities.authority(scope, boss), 5)
  let author = 'admin'
  const adminContext = {
    ...context,
    session: {
      authority: 4,
      platformTurn: true,
      userId: 'admin',
      messageId: 'm1',
      sourceMessage: (mid) => mid === 'm1' ? { userId: author, authority: 4 } : undefined,
    },
  }
  actors = ['admin']
  const authorize = buildTools(adminContext).find((tool) => tool.name === 'aura-tool-grant_user_authority')
  assert.equal(authorize.parameters.properties.authority.maximum, 4)
  author = 'other'
  assert.equal((await authorize.execute({ user_id: 'member', authority: 1 })).ok, false)
  author = 'admin'
  assert.equal((await authorize.execute({ user_id: 'boss', authority: 1 })).ok, false)
  assert.equal((await authorize.execute({ user_id: 'member', authority: 4 })).ok, true)
  assert.equal((await authorize.execute({ user_id: 'member', authority: 2.5 })).ok, false)
  assert.equal((await authorize.execute({ user_id: 'member', authority: 2, platform: 'telegram', bot_id: 'second' })).ok, true)
  assert.equal((await authorize.execute({ user_id: 'member', authority: 2 })).effective, 2)
  assert.equal(identities.authority(scope, { type: 'private', channelId: 'member', userId: 'member' }), 2)
  actors = ['boss']
  assert.equal((await authorize.execute({ user_id: 'member', authority: 1 })).ok, false)
  actors = ['admin']
  adminContext.session.participantRanks = [4, 5]
  assert.equal((await authorize.execute({ user_id: 'member', authority: 1 })).ok, false)
  adminContext.session.participantRanks = [4]
  await identities.authorize(scope, boss, 'admin', 2)
  assert.equal(identities.level(paired), 2)
  assert.equal((await authorize.execute({ user_id: 'member', authority: 1 })).ok, false)
  assert.ok(!cfg.owners.some((row) => row.userId === 'admin'))
})

test('数据库迁移、筛选、昵称编辑与跨平台关联互不转移权限', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-db-'))
  const path = join(root, 'identity.sqlite')
  const cfg = normalize({ owners: [{ platform: 'qq', botId: 'q', userId: 'same' }] })
  const directory = createIdentityDirectory(
    () => path,
    () => cfg,
  )
  const open = () => openDatabase({ path: join(root, 'app.sqlite') }, path, directory)
  let runtime = await open()
  let db = await openIdentityGroups(runtime.service, path)
  t.after(async () => {
    await runtime.close()
    directory.close()
    cleanupDir(root)
  })
  for (const [platform, botId] of [
    ['qq', 'q'],
    ['telegram', 't'],
  ]) {
    await directory.observe(
      { platform, botId },
      { type: 'private', userId: 'same', channelId: 'same', userName: '花开富贵' },
    )
  }
  const key = { platform: 'qq', botId: 'q', kind: 'user', id: 'same' }
  await directory.setNickname(key, '小明的爸爸')
  assert.equal(directory.nickname(key), '小明的爸爸')
  assert.equal(directory.list('users', 'qq', 'q', '', 30, 0).rows[0].name, '花开富贵')
  await assert.rejects(async () =>
    directory.setLevel({ ...key, platform: 'telegram', botId: 't' }, 5),
  )
  await db.changeGroup('create', 0, '真实管理员', '', '')
  const group = (await db.groups())[0].id
  for (const p of ['qq', 'telegram']) await db.changeGroup('link', group, '', p, 'same')
  assert.deepEqual(
    (await db.linked('qq', 'same', 'telegram')).map((r) => r.id),
    ['same'],
  )
  assert.equal(directory.level({ ...key, platform: 'telegram', botId: 't' }), 1)
  await directory.authorize(
    { platform: 'qq', botId: 'q' },
    { type: 'group', channelId: 'room', userId: 'same' },
    'member',
    2,
  )
  await runtime.close()
  runtime = await open()
  db = await openIdentityGroups(runtime.service, path)
  assert.equal(directory.level({ ...key, id: 'member' }), 2)
  assert.equal((await db.groups())[0].accounts.length, 2)
  await db.changeGroup('unlink', group, '', 'telegram', 'same')
  assert.equal((await db.linked('qq', 'same', 'telegram')).length, 0)
})
