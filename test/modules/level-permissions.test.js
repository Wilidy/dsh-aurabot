import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/index.ts'
import { isOwnerOf, ownerId } from '../../src/core/config/owners.ts'
import { participantRank } from '../../packages/modules/chat/turn/principals.ts'
import { createInboundFilter } from '../../src/chat/inbound/filter/global-access.ts'
import { admitsLevelZero, permits, fullHost, normalizePermissions } from '../../src/core/config/permissions.ts'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { levelFor } from '../../src/chat/policy/rules/access.ts'
import { createFileReview } from '../../packages/modules/chat-tools/local-review.ts'
import { outputTool } from '../../packages/modules/chat-tools/workspace.ts'
import { mkdtemp, writeFile, mkdir, link, readFile, rm } from 'node:fs/promises'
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
    'social',
  )
  for (let rank = 0; rank <= 5; rank++) {
    for (const [name, min] of Object.entries({
      chat: 1,
      attachments: 1,
      outputs: 1,
      drawing: 2,
      media: 2,
      grants: 4,
      localRead: 4,
      localWrite: 4,
      localSend: 4,
      delegation: 4,
      harness: 5,
      relay: 5,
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
  assert.deepEqual(permissions.level4, ['harness'])
  assert.equal(fullHost({ permissions }), false)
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
  old.level2 = old.level2.filter((key) => key !== 'media')
  const updated = normalize({ permissions: old })
  assert.ok(permits(updated, 2, 'media'))
  updated.permissions.level2 = old.level2
  assert.equal(permits(normalize(updated), 2, 'media'), false)
  assert.equal(permits(normalize({ permissions: { level2: ['chat'] } }), 2, 'media'), false)
  for (const key of ['drawing', 'media']) {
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

test('审批绑定当前机器人、主人私聊、申请人及本次操作，撤权和卸载立即失效', async () => {
  const target = { platform: 'qq', botId: 'bot', id: '4', type: 'private' }
  const session = { userId: '4', authority: 4, platformTurn: true }
  const config = normalize({ owners })
  let answer, dispose, note
  const bot = {
    platform: 'qq',
    id: 'bot',
    selfId: '123',
    status: 'online',
    sendPrivateMessage: (id, msg) => {
      assert.equal(id, '5')
      note = msg.attrs.content
    },
  }
  const review = createFileReview({
    root: { config },
    bots: { get: () => bot },
    middleware: (fn) => (answer = fn),
    on: (_, fn) => (dispose = fn),
  })
  const ask = () => review({ bot, target, session }, 'localWrite', process.cwd() + '/a.txt', 'new')
  const reply = (over = {}) =>
    answer(
      {
        content:
          '同意文件 ' + note.match(/同意文件 ([\da-f]+)/)[1] + ' ' + process.cwd() + '/a.txt',
        target: { ...target, id: '5' },
        userId: '5',
        bot,
        authority: 5,
        send: () => {},
        ...over,
      },
      () => false,
    )
  const first = ask()
  await Promise.resolve()
  assert.match(note, /new/)
  assert.equal(await reply({ authority: 4 }), false)
  assert.equal(await reply({ target: { ...target, type: 'group' } }), false)
  assert.equal(await reply({ bot: { ...bot, selfId: 'different' } }), true)
  assert.equal(await reply(), true)
  const valid = await first
  assert.ok(valid())
  assert.equal(await reply(), true)
  const second = ask()
  await Promise.resolve()
  config.permissions.level4 = []
  assert.equal(valid(), false)
  await reply()
  assert.equal(await second, undefined)
  config.permissions = normalizePermissions()
  const last = ask()
  await Promise.resolve()
  dispose()
  assert.equal(await last, undefined)
})

test('受托目录精确限定账号、范围和操作，文件链接与同名前缀目录不能获得许可', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aura-grants-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const directory = join(dir, 'work')
  await mkdir(directory)
  const file = join(directory, 'case.txt')
  await writeFile(file, 'ok')
  const target = { platform: 'qq', botId: 'bot', id: '4', type: 'private' }
  const session = { userId: '4', authority: 4, platformTurn: true }
  const config = normalize({
    owners,
    approvalViaChat: false,
    delegatedFiles: [{ platform: 'qq', botId: 'bot', userId: '4', directory, send: false }],
  })
  const bot = { platform: 'qq', id: 'bot', selfId: '123', status: 'online' }
  const review = createFileReview({ root: { config }, bots: { get: () => bot } })
  const ask = (op, path = file) => review({ bot, target, session }, op, path)
  const valid = await ask('localRead')
  assert.ok(valid())
  assert.equal(await ask('localSend'), undefined)
  assert.equal(await ask('localWrite'), undefined)
  assert.equal(await ask('localRead', join(dir, 'work2', 'case.txt')), undefined)
  session.userId = 'other'
  assert.equal(await ask('localRead'), undefined)
  session.userId = '4'
  config.delegatedFiles[0].send = true
  assert.ok((await ask('localSend'))())
  await link(file, join(dir, 'linked.txt'))
  assert.equal(await ask('localRead'), undefined)
  config.delegatedFiles = []
  assert.equal(valid(), false)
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
