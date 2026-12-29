import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'
import { isOwnerOf, ownerId, setOwnerBots, isOwnerRoom } from '../../src/core/config/owners.ts'
import { participantRank } from '../../packages/modules/chat/turn/principals.ts'
import { createInboundFilter } from '../../src/chat/inbound/filter/global-access.ts'
import { features, admitsLevelZero, permits, fullHost, normalizePermissions } from '../../src/core/config/permissions.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { levelFor } from '../../src/chat/policy/rules/access.ts'
import { createFileReview, checkedSource } from '../../packages/modules/chat-tools/local-review.ts'
import { outputTool } from '../../packages/modules/chat-tools/workspace.ts'
import { mkdtemp, writeFile, link, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const owners = [
  { platform: 'qq', botId: 'bot', userId: '4', role: 4 },
  { platform: 'qq', botId: 'bot', userId: '5', role: 5 },
]
test('等级默认值、空选、自定义授权及所有者身份', () => {
  const cfg = normalize({ owners })
  assert.equal(ownerId(cfg), '5')
  assert.equal(isOwnerOf(cfg, '4', 'qq', 'bot'), false)
  assert.equal(
    levelFor(cfg, { kind: 'private', userId: '4', chatId: 'private:4#qq/bot' }),
    'full',
  )
  for (let rank = 0; rank <= 5; rank++) {
    for (const [name, min] of Object.entries({
      chat: 1,
      attachments: 1,
      outputs: 1,
      drawing: 2,
      video: 2,
      cover: 2,
      grants: 4,
      localRead: 4,
      localWrite: 4,
      localSend: 4,
      delegation: 4,
      harness: 4,
      relay: 4,
    }))
      assert.equal(permits(cfg, rank, name), rank >= min, name + ' ' + rank)
  }
  const permissions = normalizePermissions({
    level0: ['chat'],
    level1: [],
    level2: ['web', 'web', 'localRead', 'xyz'],
    level4: ['harness'],
    level5: ['harness'],
  })
  assert.deepEqual(permissions.level0, ['chat'])
  assert.equal(permits({ permissions }, 0, 'chat'), true)
  assert.equal(permits({ permissions }, 0, 'commands'), false)
  assert.equal(permits({ permissions: { level0: ['xyz'] } }, 0, 'xyz'), false)
  assert.equal(permits({ permissions: { level6: ['chat'] } }, 6, 'chat'), false)
  assert.deepEqual(permissions.level1, [])
  assert.deepEqual(permissions.level2, ['web', 'localRead'])
  assert.deepEqual(permissions.level4, Object.keys(features))
  assert.deepEqual(permissions.level5, permissions.level4)
  assert.equal(fullHost({ permissions }), true)
  assert.deepEqual(normalize({ permissions }).permissions, permissions)
})

test('仅在身份目录确认用户为零级且会话仍可用时采用零级工具权限', () => {
  const target = { platform: 'qq', botId: 'b', type: 'private', id: 'u' }
  const read = directory => participantRank(directory, target, 'u')
  const known = { read: () => 0, isLevelZero: (_scope, id) => id === 'u', accepts: () => true }
  assert.equal(read(known), 0)
  for (const directory of [null, { read: () => 0 }, { ...known, accepts: () => false }]) {
    assert.equal(permits({ permissions: { level0: ['tools'] } }, read(directory), 'tools'), false)
  }
})

test('零级聊天权限仍受白名单和显式封禁限制，撤销后立即关闭入口', () => {
  const cfg = normalize({ permissions: { level0: ['tools'] } })
  const filter = createInboundFilter(() => cfg.inboundAccess, () => admitsLevelZero(cfg))
  const session = { bot: { platform: 'qq', id: 'bot' }, type: 'private', channelId: 'u', userId: 'u', authority: 0 }
  cfg.inboundAccess.privateUsers = [{ platform: 'qq', id: 'u' }]
  assert.equal(filter(session), false)
  cfg.permissions.level0.push('chat')
  assert.equal(filter(session), true)
  assert.equal(filter({ ...session, userId: 'other' }), false)
  cfg.inboundAccess.blacklistEnabled = true
  cfg.inboundAccess.blockedUsers = [{ platform: 'qq', id: 'u' }]
  assert.equal(filter(session), false)
  cfg.inboundAccess.blockedUsers = []
  cfg.permissions.level0 = []
  assert.equal(filter(session), false)
})

test('一级可单独开放创作，旧默认二级升级后可单独撤销视频和翻唱', () => {
  const old = normalizePermissions()
  old.level2 = old.level2.filter((key) => key !== 'video' && key !== 'cover')
  const updated = normalize({ permissions: old })
  assert.ok(permits(updated, 2, 'media'))
  updated.permissions.level2 = old.level2
  assert.equal(permits(normalize(updated), 2, 'media'), false)
  assert.equal(permits(normalize({ permissions: { level2: ['chat'] } }), 2, 'media'), false)
  for (const key of ['drawing', 'video', 'cover']) {
    assert.equal(permits({ permissions: { level1: [key] } }, 1, key), true)
    assert.ok(normalizePermissions({ level1: [key] }).level1.includes(key))
  }
})

test('每台机器人只认一个五级主人，实例绑定优先于旧平台绑定', () => {
  const cfg = normalize({ owners: [
    { platform: 'qq', userId: 'shared', role: 5 },
    { platform: 'qq', botId: 'bot', userId: 'first', role: 5 },
    { platform: 'qq', botId: 'bot', userId: 'other', role: 5 },
  ] })
  assert.deepEqual(cfg.owners.map((row) => row.role), [5, 5, 4])
  assert.equal(isOwnerOf(cfg, 'shared', 'qq', 'bot'), false)
  assert.equal(isOwnerOf(cfg, 'shared', 'qq', 'second'), true)
  assert.equal(isOwnerOf(cfg, 'first', 'qq', 'bot'), true)
  assert.equal(isOwnerOf(cfg, 'other', 'qq', 'bot'), false)
})

test('分级开关同时限制工具概览、已展开工具和指令调用，修改后旧句柄失效', async () => {
  let count = 0
  const rec = {
    key: 'paint',
    moduleId: 'paint',
    source: 'user',
    def: { toolSummary: '绘画' },
    tools: [
      { name: 'draw_image', description: '绘画', execute: () => ({ ok: true, count: ++count }) },
    ],
  }
  const cfg = normalize({})
  const registry = createContributions(
    new Map([[rec.key, rec]]),
    () => cfg,
    assert.fail,
    assert.fail,
  )
  const where = {
    sessionId: 's',
    chat: { kind: 'private', chatId: 'private:2#qq/bot' },
    session: { authority: 1 },
    actors: () => ['2'],
  }
  const turn = Symbol()
  const list = () => registry.chatTools(where, false, { turn })
  assert.equal(list().length, 0)
  where.session.authority = 2
  const loader = list()[0]
  assert.equal((await loader.execute({ plugins: ['paint'] })).ok, true)
  const old = list().find((t) => t.name === 'aura-tool-draw_image')
  const command = registry.buildTools(where)[0]
  assert.ok((await old.execute({})).ok)
  cfg.permissions.level2 = []
  assert.equal(list().length, 0)
  assert.equal((await old.execute({})).ok, false)
  assert.equal((await command.execute({})).ok, false)
  assert.equal(count, 1)
  where.session.authority = 1
  where.session.participantRanks = [1, 2]
  cfg.permissions.level1 = ['drawing']
  assert.equal(list().length, 0)
  cfg.permissions.level2 = ['drawing']
  assert.ok(list().length)
  where.session.authority = 0
  where.session.participantRanks = [0, 2]
  assert.equal(list().length, 0)
  cfg.permissions.level0 = ['drawing']
  assert.ok(list().length)
  cfg.permissions.level0 = []
  assert.equal(list().length, 0)
  where.session.authority = 2
  where.session.participantRanks = [2, 2]
  assert.ok(list().length)
})

test('管理员和主人按当前机器人直接操作文件，撤权、切换账号与卸载立即失效', async t => {
  const target = { platform: 'qq', botId: 'bot', id: '4', type: 'private' }
  const session = { userId: '4', authority: 4, platformTurn: true }
  const config = normalize({ owners })
  const bot = { selfId: '123', status: 'online', sendPrivateMessage: assert.fail }
  let dispose
  const review = createFileReview({
    root: { config }, bots: { get: () => bot }, on: (_, fn) => (dispose = fn),
  })
  const file = join(tmpdir(), 'note.txt')
  const ask = (operation = 'localWrite') => review({ bot, target, session }, operation, file)
  const valid = await ask()
  assert.ok(valid())
  for (const operation of ['localRead', 'localSend']) assert.ok((await ask(operation))())
  session.authority = 3
  assert.equal(valid(), false)
  assert.equal(await ask(), undefined)
  session.authority = 4
  bot.selfId = 'other'
  assert.equal(valid(), false)
  bot.selfId = '123'
  target.botId = 'other'
  assert.equal(await ask(), undefined)
  target.botId = 'bot'
  session.authority = 5
  target.id = session.userId = '5'
  const ownerValid = await ask()
  assert.ok(ownerValid())
  dispose()
  assert.equal(ownerValid(), false)
  const dir = await mkdtemp(join(tmpdir(), 'aura-links-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'note.txt')
  await writeFile(path, 'note')
  await link(path, join(dir, 'link.txt'))
  await assert.rejects(checkedSource(path), /链接/)
})

test('目录授权按平台和机器人生效，撤权即时生效，不修改主人的收件地址', t => {
  const cfg = normalize({ owners })
  let rank = 4
  t.after(setOwnerBots(() => [], undefined, (platform, bot, id) =>
    platform === 'qq' && bot === 'bot' && id === 'guest' ? rank : 1))
  const filter = createInboundFilter(() => cfg.inboundAccess)
  const source = { type: 'private', userId: 'guest', channelId: 'guest', platform: 'qq', botId: 'bot' }
  assert.equal(filter(source), true)
  assert.equal(filter({ ...source, botId: 'other' }), false)
  assert.equal(isOwnerRoom(cfg, 'private:guest#qq/bot'), true)
  assert.equal(ownerId(cfg), '5')
  rank = 3
  assert.equal(filter(source), false)
  assert.equal(isOwnerRoom(cfg, 'private:guest#qq/bot'), false)
})

test('普通用户只能创建任务内的新文本并发回原会话，无法指定目录或覆盖同名文件', async (t) => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'aura-output-'))
  t.after(() => rm(workspaceDir, { recursive: true, force: true }))
  const session = { userId: 'guest', authority: 1, platformTurn: true }
  const config = normalize({ workspaceDir })
  const bot = { platform: 'qq', id: 'bot', selfId: '123', status: 'online', supports: () => true }
  const paths = []
  const hub = {
    sendFile: (id, file) => {
      assert.equal(id, 'group:g')
      paths.push(file)
      return true
    },
  }
  const tool = outputTool(
    { root: { config }, bots: { get: () => bot } },
    {
      hub,
      bot,
      chat: { chatId: 'group:g' },
      target: { platform: 'qq', botId: 'bot', type: 'group', id: 'g' },
      session,
    },
  )
  assert.equal((await tool.execute({ name: '../case.txt', content: 'abc' })).ok, false)
  for (const content of ['abc', 'xyz'])
    assert.ok((await tool.execute({ name: 'case.txt', content })).ok)
  assert.notEqual(paths[0], paths[1])
  assert.ok(paths[0].startsWith(join(workspaceDir, 'outputs')))
  assert.equal(await readFile(paths[0], 'utf8'), 'abc')
  assert.equal(await readFile(paths[1], 'utf8'), 'xyz')
})
