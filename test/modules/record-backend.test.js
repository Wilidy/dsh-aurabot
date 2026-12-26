import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { $ } from 'minato'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { startRecordDatabase } from '../../packages/modules/database/record-engine.ts'
import { messageLogOf } from '../../src/core/store/messages.ts'
import { openPersonaMemories } from '../../packages/modules/memory/engine/store/store.ts'
import { openDatabase } from '../../packages/modules/database/transfer.ts'
import { cleanupDir } from '../helpers/cleanup.js'

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aura-records-'))
  const identity = join(dir, 'identity.sqlite')
  const directory = createIdentityDirectory(
    () => identity,
    () => ({}),
  )
  const state = new Map()
  let records = {
    kind: 'records',
    legacyJournal: join(dir, 'database.jsonl'),
    initialized: () => state.size > 0,
    load: () => structuredClone([...state.values()]),
    commit(put, drop) {
      for (const k of drop) state.delete(k)
      for (const row of put) state.set(row.name, structuredClone(row))
    },
    replace(tables) {
      state.clear()
      this.commit(tables, [])
    },
  }
  if (process.env.AURA_TEST_JSONL_MODULE) {
    const plugin = await import(process.env.AURA_TEST_JSONL_MODULE)
    records = plugin.openDatabaseBackend({ dataDir: (file) => join(dir, file) })
  }
  t.after(() => {
    directory.close()
    cleanupDir(dir)
  })
  return {
    dir,
    directory,
    records,
    sqlite: { path: join(dir, 'plugin.sqlite') },
    open: (b) => openDatabase(b, identity, directory),
  }
}
test('SQLite → records → restart → SQLite preserves typed rows, identities, queries and transaction isolation', async (t) => {
  const { directory, records, sqlite, open } = await setup(t)
  let engine = await open(sqlite)
  await directory.observe(
    { platform: 'qq', botId: 'bot' },
    { type: 'private', channelId: 'u', userId: 'u', userName: '名字' },
  )
  await directory.observe(
    { platform: 'qq', botId: 'bot' },
    { type: 'group', channelId: 'g-100', userId: 'u', userName: '名字', channelName: '测试群' },
  )
  try {
    let db = engine.service
    assert.equal('auth' in (await db.get('channel', { id: 'g-100' }))[0], false)
    db.extend(
      'items',
      { id: 'unsigned', n: 'integer', date: 'timestamp', info: 'json' },
      { autoInc: true },
    )
    db.extend('user', { color: 'string' })
    const date = new Date(123456789)
    const info = { $aura: ['literal'], example: { bytes: 'b' } }
    await db.create('items', { n: 1, date, info })
    await db.set('user', { id: 'u' }, { color: 'red' })
    await engine.migrate(records)
    await engine.close()
    const oldTables = records.load()
    const channel = oldTables.find((t) => t.name === 'channel')
    channel.fields.auth = { type: 'integer', initial: 4 }
    records.replace(oldTables)
    engine = await open(records)
    db = engine.service
    assert.deepEqual((await db.get('items'))[0], { id: 1, n: 1, date, info })
    assert.equal('auth' in (await db.get('channel', { id: 'g-100' }))[0], false)
    const migratedUser = (await db.get('user', { id: 'u' }))[0]
    assert.equal(migratedUser.color, 'red')
    assert.deepEqual(migratedUser.channelId, ['g-100'])
    assert.deepEqual(migratedUser.channelNicknames, [
      { type: 'group', channelId: 'g-100', nickname: '名字' },
    ])
    await db.set('user', { id: 'u' }, { auth: 2, nickname: '昵称' })
    assert.equal(directory.level({ platform: 'qq', botId: 'bot', kind: 'user', id: 'u' }), 2)
    await assert.rejects(db.set('user', { id: 'u' }, { auth: 5 }))
    await assert.rejects(
      db.withTransaction(async (tx) => {
        await tx.create('items', { n: 2 })
        throw Error('cancel')
      }),
      /cancel/,
    )
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => db.create('items', { n: i + 2, date, info })),
    )
    assert.equal(await db.eval('items', (r) => $.sum(r.n)), 28)
    assert.deepEqual(
      await db
        .select('items', { n: { $gte: 5 } })
        .orderBy('n', 'desc')
        .limit(2)
        .project(['n'])
        .execute(),
      [{ n: 7 }, { n: 6 }],
    )
    await db.withTransaction(async (tx) => {
      await tx.upsert('items', [{ id: 2, n: 10 }])
      await tx.remove('items', { id: 7 })
    })
    await engine.close()
    engine = await open(records)
    assert.equal((await engine.service.get('items', { id: 2 }))[0].n, 10)
    await engine.migrate(sqlite)
    await engine.close()
    engine = await open(sqlite)
    engine.service.extend(
      'items',
      { id: 'unsigned', n: 'integer', date: 'timestamp', info: 'json' },
      { autoInc: true },
    )
    assert.deepEqual((await engine.service.get('items', { id: 1 }))[0], { id: 1, n: 1, date, info })
    assert.deepEqual((await engine.service.get('user', { id: 'u' }))[0].channelId, ['g-100'])
    assert.deepEqual((await engine.service.get('user', { id: 'u' }))[0].channelNicknames, [
      { type: 'group', channelId: 'g-100', nickname: '名字' },
    ])
    assert.equal((await engine.service.create('items', { n: 9 })).id, 8)
  } finally {
    await engine.close()
  }
})
test('driver handoff and restart keep committed chat, memory and authority', async (t) => {
  const { dir, directory, sqlite, records, open } = await setup(t)
  const account = { platform: 'qq', botId: 'bot', kind: 'user', id: 'member' }
  const message = { t: 1, who: '成员', text: '跨驱动聊天流水' }
  const state = { items: [{ id: 'fact', text: '跨驱动记忆' }] }
  let engine = await open(sqlite)
  try {
    const journal = await messageLogOf(engine.service, 'persona', dir)
    const memory = (await openPersonaMemories(engine.service, [])).open('persona')
    await journal.append('2026-12-01', message)
    await memory.run(() => memory.save(state))
    await directory.observe(account, { type: 'private', channelId: account.id, userId: account.id })
    await directory.grantFromConsole(account, 4)
    for (const target of [records, sqlite]) {
      const release = await engine.migrate(target)
      release()
      await engine.close()
      engine = await open(target)
      const reopened = await messageLogOf(engine.service, 'persona', dir)
      assert.deepEqual(await reopened.read('2026-12-01'), [message])
      const memories = await openPersonaMemories(engine.service, [])
      assert.deepEqual(memories.open('persona').load(), state)
      assert.equal(directory.level(account), 4)
    }
  } finally {
    await engine.close()
  }
})

test('记录后端省略的可空权限字段可反复切回 SQLite，并保留显式等级零', async (t) => {
  const { records, sqlite, open } = await setup(t)
  let engine = await open(sqlite)
  try {
    engine.service.extend(
      'sparse_level',
      {
        id: 'string',
        level: { type: 'integer', nullable: true, initial: null },
      },
      { primary: 'id' },
    )
    await engine.service.create('sparse_level', { id: 'unset', level: null })
    await engine.service.create('sparse_level', { id: 'zero', level: 0 })
    await engine.migrate(records)
    await engine.close()
    const tables = records.load()
    const rows = tables.find((t) => t.name === 'sparse_level').rows
    delete rows.find((r) => r.id === 'unset').level
    records.replace(tables)
    engine = await open(records)
    for (let i = 0; i < 3; i++) {
      await engine.migrate(sqlite)
      await engine.close()
      engine = await open(sqlite)
      await engine.migrate(records)
      await engine.close()
      engine = await open(records)
      assert.deepEqual(await engine.service.get('sparse_level', {}, { sort: { id: 'asc' } }), [
        { id: 'unset', level: null },
        { id: 'zero', level: 0 },
      ])
    }
  } finally {
    await engine.close()
  }
})

test('legacy SQL journal is imported once and incomplete trailing bytes are ignored', async (t) => {
  const { records, dir, open } = await setup(t)
  writeFileSync(
    join(dir, 'database.jsonl'),
    JSON.stringify([
      ['CREATE TABLE inventory(id INTEGER PRIMARY KEY,name TEXT)', []],
      ['INSERT INTO inventory VALUES(?,?)', [7, '原数据']],
    ]) + '\n[broken',
  )
  const e = await open(records)
  try {
    assert.deepEqual(await e.service.get('inventory'), [{ id: 7, name: '原数据' }])
  } finally {
    await e.close()
  }
})

test('async native driver imports, executes and exports rows without a SQL backend', async (t) => {
  const { records, sqlite, open } = await setup(t)
  const native = {
    kind: 'minato',
    open: ({ directory }) => startRecordDatabase(records, directory),
    replace: async (tables) => records.replace(tables),
    load: async () => records.load(),
  }
  let engine = await open(sqlite)
  try {
    engine.service.extend('notes', { id: 'unsigned', text: 'string' }, { autoInc: true })
    await engine.service.create('notes', { text: 'one' })
    await engine.migrate(native)
    await engine.close()
    engine = await open(native)
    await engine.service.set('notes', { id: 1 }, { text: 'two' })
    await assert.rejects(engine.migrate({ ...native, load: async () => [] }), /不一致/)
    assert.equal((await engine.service.create('notes', { text: 'three' })).id, 2)
    await engine.migrate(sqlite)
    await engine.close()
    engine = await open(sqlite)
    engine.service.extend('notes', { id: 'unsigned', text: 'string' }, { autoInc: true })
    assert.deepEqual(await engine.service.get('notes', {}, { sort: { id: 'asc' } }), [
      { id: 1, text: 'two' },
      { id: 2, text: 'three' },
    ])
  } finally {
    await engine.close()
  }
})

for (const kind of ['sqlite', 'records']) {
  test(kind + ' 按群保存真实名片，并发合并、重复跳写、写入失败后恢复', { timeout: 12000 }, async (t) => {
    const fixture = await setup(t)
    const { directory, open } = fixture
    const engine = await open(fixture[kind])
    t.after(() => engine.close())
    const db = engine.service
    const account = { platform: 'qq', botId: 'bot' }
    const key = { ...account, kind: 'user', id: 'u' }
    const user = async () => (await db.get('user', key))[0]
    const observe = (channelId, memberName, type = 'group', scope = account) =>
      directory.observe(scope, {
        userId: 'u', userName: '平台账号', memberName, type, channelId, channelName: '群' + channelId,
      })
    const tx = t.mock.method(db, 'withTransaction')
    await Promise.all(Array.from({ length: 200 }, (_, i) => observe('g' + (i % 2), '昵称' + i)))
    assert.equal(tx.mock.callCount(), 1)
    assert.deepEqual((await user()).channelId, ['g0', 'g1'])
    const names = [
      { type: 'group', channelId: 'g0', nickname: '昵称198' },
      { type: 'group', channelId: 'g1', nickname: '昵称199' },
    ]
    assert.deepEqual((await user()).channelNicknames, names)
    for (let i = 0; i < 25; i++) await observe('g0', '昵称198')
    assert.equal(tx.mock.callCount(), 1)
    await db.set('user', key, { nickname: '主人' })
    await observe('g0', '另一位', 'group', { ...account, botId: 'other' })
    await observe('g0', '其他平台', 'group', { ...account, platform: 'other' })
    await observe('g0', '私聊', 'private')
    await observe('g0', '频道名片', 'channel')
    await directory.observe(account, { userId: 'u', userName: 'u', channelId: 'g0', type: 'group' })
    assert.equal((await db.get('channel', { ...account, id: 'g0', kind: 'group' }))[0].name, '群g0')
    assert.equal((await user()).nickname, '主人')
    assert.deepEqual((await user()).channelNicknames, [
      ...names, { type: 'channel', channelId: 'g0', nickname: '频道名片' },
    ])
    await assert.rejects(db.set('user', key, { channelNicknames: [] }), /所在群组/)
    tx.mock.mockImplementationOnce(async () => { throw Error('写入失败') })
    await assert.rejects(observe('g0', '未提交'), /写入失败/)
    assert.equal((await user()).channelNicknames[0].nickname, '昵称198')
    await observe('g0', '新名片')
    assert.equal((await user()).channelNicknames[0].nickname, '新名片')
  })
}

test('旧 records 缺少群名片时保留群列表，并在后续消息中补齐', async (t) => {
  const { directory, records, open } = await setup(t)
  const scope = { platform: 'qq', botId: 'bot' }
  const msg = { userId: 'u', userName: '用户', channelId: '001', type: 'group' }
  let engine = await open(records)
  await directory.observe(scope, msg)
  await engine.close()
  const tables = records.load()
  for (const table of tables.filter((table) => ['identity_subject', 'user'].includes(table.name))) {
    delete table.fields.is_bot
    for (const row of table.rows) delete row.is_bot
    delete table.fields.channelNicknames
    for (const row of table.rows) delete row.channelNicknames
  }
  records.replace(tables)
  engine = await open(records)
  const user = async () => (await engine.service.get('user', { ...scope, id: 'u' }))[0]
  assert.deepEqual((await user()).channelId, ['001'])
  assert.deepEqual((await user()).channelNicknames, [])
  assert.equal((await user()).is_bot, false)
  await directory.markBots(scope, ['u'], true)
  await directory.observe(scope, { ...msg, memberName: '群名片' })
  await engine.close()
  engine = await open(records)
  assert.equal((await user()).is_bot, true)
  assert.deepEqual((await user()).channelNicknames, [
    { type: 'group', channelId: '001', nickname: '群名片' },
  ])
  await engine.close()
})
