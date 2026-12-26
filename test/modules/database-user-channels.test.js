import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { startDatabase } from '../../packages/modules/database/engine.ts'
import { createMemoryStore } from '../../packages/modules/memory/engine/index.ts'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

test('会话选择器能找到第 101 个群，区分平台、机器人、群聊与私聊', () => {
  const directory = createIdentityDirectory(() => '', () => ({}))
  const scope = { platform: 'qq', botId: 'one' }
  directory.publish(Array.from({ length: 101 }, (_, i) => ({
    key: { ...scope, kind: 'group', id: String(i + 1) },
    patch: { name: '群' + (i + 1) },
  })))
  directory.publish([
    { key: { ...scope, kind: 'user', id: '101' }, patch: { name: '管理员' } },
    { key: { ...scope, kind: 'private', id: '101' }, patch: {} },
    { key: { ...scope, botId: 'two', kind: 'group', id: '102' }, patch: {} },
    { key: { ...scope, platform: 'other', kind: 'group', id: '103' }, patch: {} },
  ])
  const groups = directory.conversationTargets('qq', 'one', true)
  assert.equal(groups.size, 101)
  assert.equal(groups.get('group:101').name, '群101')
  const all = directory.conversationTargets('qq', '', false)
  assert.equal(all.size, 103)
  assert.equal(all.get('private:101').name, '管理员')
  assert.equal(all.get('group:102').name, '102')
})

test('user.channelId 记录共同群组、去重、跨平台/跨机器人隔离且重启持久化', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-user-channels-'))
  const identityPath = join(dir, 'identity.sqlite')
  const backend = { path: join(dir, 'plugin.sqlite') }
  const directory = createIdentityDirectory(
    () => identityPath,
    () => ({}),
  )
  let engine = await startDatabase(backend, identityPath, directory)
  t.after(async () => {
    await engine.close()
    directory.close()
    cleanupDir(dir)
  })

  await directory.observe(
    { platform: 'qq', botId: 'bot-a' },
    { type: 'private', channelId: '123', userId: '123', userName: 'QQ用户' },
  )
  assert.deepEqual(
    (await engine.service.get('user', { platform: 'qq', botId: 'bot-a', id: '123' }))[0].channelId,
    [],
  )

  await directory.observe(
    { platform: 'qq', botId: 'bot-a' },
    { type: 'group', channelId: 'g1', userId: '123', userName: 'QQ用户', channelName: '一群' },
  )
  await directory.observe(
    { platform: 'qq', botId: 'bot-a' },
    { type: 'group', channelId: 'g1', userId: '123', userName: 'QQ用户' },
  )
  await directory.observe(
    { platform: 'qq', botId: 'bot-a' },
    { type: 'channel', channelId: 'c2', userId: '123', userName: 'QQ用户' },
  )
  await directory.observe(
    { platform: 'qq', botId: 'bot-a' },
    { type: 'private', channelId: '123', userId: '123', userName: 'QQ用户' },
  )

  await directory.observe(
    { platform: 'telegram', botId: 'bot-tg' },
    { type: 'group', channelId: 'tg-9', userId: '123', userName: 'TG用户' },
  )
  await directory.observe(
    { platform: 'qq', botId: 'bot-b' },
    { type: 'group', channelId: 'g9', userId: '123', userName: 'QQ用户' },
  )

  assert.deepEqual(directory.channelsOf({ platform: 'qq', botId: 'bot-a', id: '123' }), [
    'g1',
    'c2',
  ])
  assert.deepEqual(directory.channelsOf({ platform: 'telegram', botId: 'bot-tg', id: '123' }), [
    'tg-9',
  ])
  assert.deepEqual(directory.channelsOf({ platform: 'qq', botId: 'bot-b', id: '123' }), ['g9'])

  const rows = await engine.service.get(
    'user',
    { id: '123' },
    { sort: { platform: 'asc', botId: 'asc' } },
  )
  assert.equal(rows.length, 3)
  assert.deepEqual(
    rows.map((r) => [r.platform, r.botId, r.channelId]),
    [
      ['qq', 'bot-a', ['g1', 'c2']],
      ['qq', 'bot-b', ['g9']],
      ['telegram', 'bot-tg', ['tg-9']],
    ],
  )

  await assert.rejects(
    engine.service.set(
      'user',
      { platform: 'qq', botId: 'bot-a', kind: 'user', id: '123' },
      { channelId: ['hacked'] },
    ),
    /所在群组/,
  )

  const scope = { platform: 'qq', botId: 'bot-a' }
  await assert.rejects(directory.markBots(scope, ['123', 'unknown'], true))
  assert.equal(directory.isBot(scope, '123'), false)
  await directory.markBots(scope, ['123', '123'], true)
  await directory.observe(scope, { type: 'group', channelId: 'g1', userId: '123', userName: '新昵称' })
  assert.equal(directory.isBot({ ...scope, botId: 'bot-b' }, '123'), false)
  assert.equal((await engine.service.get('user', { ...scope, id: '123' }))[0].is_bot, true)
  await engine.close()
  engine = await startDatabase(backend, identityPath, directory)
  assert.deepEqual(directory.botUsers(scope).map(row => row.id), ['123'])
  await directory.markBots(scope, ['123'], false)
  assert.equal(await directory.inferBot(scope, '123'), false)
  await directory.observe(scope, { type: 'group', channelId: 'g1', userId: '123', author: { isBot: true } })
  assert.equal(await directory.inferBot({ ...scope, botId: 'bot-b' }, '123'), true)
  assert.equal(directory.isBot(scope, '123'), false)
  assert.deepEqual(
    (await engine.service.get('user', { platform: 'qq', botId: 'bot-a', id: '123' }))[0].channelId,
    ['g1', 'c2'],
  )
  assert.deepEqual(directory.channelsOf({ platform: 'qq', botId: 'bot-a', id: '123' }), [
    'g1',
    'c2',
  ])
})

test('旧版 SQLite 库缺少 channelId 列时自动补列并返回空数组', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-legacy-user-channels-'))
  const identityPath = join(dir, 'identity.sqlite')
  const pluginPath = join(dir, 'plugin.sqlite')
  const legacyDb = new DatabaseSync(pluginPath)
  legacyDb.exec(`
    CREATE TABLE identity_subject (
      platform TEXT NOT NULL,
      botId TEXT NOT NULL,
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      alias TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      level INTEGER,
      seen REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (platform, botId, kind, id)
    );
    INSERT INTO identity_subject (platform, botId, kind, id, name, alias, nickname, level, seen)
    VALUES ('qq', 'bot-old', 'user', '777', '老用户', '', '', 1, 1000);
  `)
  legacyDb.close()

  const directory = createIdentityDirectory(
    () => identityPath,
    () => ({}),
  )
  const engine = await startDatabase({ path: pluginPath }, identityPath, directory)
  t.after(async () => {
    await engine.close()
    directory.close()
    cleanupDir(dir)
  })

  const [legacyUser] = await engine.service.get('user', {
    platform: 'qq',
    botId: 'bot-old',
    id: '777',
  })
  assert.equal(legacyUser.name, '老用户')
  assert.equal(legacyUser.is_bot, false)
  assert.deepEqual(legacyUser.channelNicknames, [])
  assert.deepEqual(legacyUser.channelId, [])

  await directory.observe(
    { platform: 'qq', botId: 'bot-old' },
    { type: 'group', channelId: 'g-legacy', userId: '777', userName: '老用户' },
  )
  assert.deepEqual(
    (await engine.service.get('user', { platform: 'qq', botId: 'bot-old', id: '777' }))[0]
      .channelId,
    ['g-legacy'],
  )
})

test('人物面板可见共同群组，模型工具不披露群列表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-card-channels-'))
  const OWNER = '100001'
  const ALICE = '200002'
  let state = {
    items: [
      {
        id: 'm1',
        text: '爱喝乌龙茶',
        about: ALICE,
        chatId: 'group:g1#qq/bot-a',
        at: Date.now(),
        importance: 0.7,
        kind: 'fact',
      },
    ],
    profiles: { [ALICE]: { name: '小爱', alias: '爱酱', persona: '热心' } },
    chats: {},
    insights: {},
    styles: {},
    shortTerm: {},
    relations: [],
    gists: [],
    assoc: {},
  }
  const cfg = normalize({ owners: [{ platform: 'qq', botId: 'bot-a', userId: OWNER, role: 5 }] })
  const memory = createMemoryStore({
    storage: {
      load: () => structuredClone(state),
      save: (next) => {
        state = structuredClone(next)
      },
      run: (fn) => fn(),
      close() {},
    },
    dsh: null,
    getConfig: () => cfg,
    hub: null,
    log: { info() {}, warn() {}, debug() {} },
    directory: dir,
    userChannels: (userId, scope) =>
      userId === ALICE && (!scope || (scope.platform === 'qq' && scope.botId === 'bot-a'))
        ? ['g1', 'g2']
        : [],
  })
  try {
    const card = memory.personaPerson(ALICE)
    assert.deepEqual(card.channelId, ['g1', 'g2'])
    assert.deepEqual(card.person.channelId, ['g1', 'g2'])

    const ownerRes = memory.lookupPerson(
      { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/bot-a` },
      ALICE,
    )
    assert.equal(ownerRes.channelId, undefined)
    assert.doesNotMatch(ownerRes.message, /共同群组|爱酱/)

    const selfRes = memory.lookupPerson(
      { kind: 'private', userId: ALICE, chatId: `private:${ALICE}#qq/bot-a` },
      ALICE,
    )
    assert.equal(selfRes.channelId, undefined)
    assert.doesNotMatch(selfRes.message, /共同群组/)

    const groupRes = memory.lookupPerson(
      { kind: 'group', userId: '999999', chatId: 'group:g1#qq/bot-a' },
      ALICE,
      ['999999'],
    )
    assert.equal(groupRes.channelId, undefined)
    assert.doesNotMatch(groupRes.message, /共同群组/)
  } finally {
    memory.close()
    cleanupDir(dir)
  }
})

test('数据库前端表格展示原始字段名称，不翻译表头', () => {
  const src = readFileSync(join(process.cwd(), 'packages/modules/database/web/Panel.tsx'), 'utf8')
  assert.equal(src.includes('const fieldNames'), false)
  assert.equal(src.includes('平台名称'), false)
  assert.match(src, /<th key=\{k\}>\s*\{k\}/)
})
