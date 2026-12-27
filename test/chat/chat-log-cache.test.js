import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { testDatabase } from '../helpers/database.js'
import { messageLogOf } from '../../src/core/store/messages.ts'
import { createHub } from '../helpers/hub.js'
import { normalize } from '../../src/core/config/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

async function setup(t) {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-chatlog-cache-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    enabled: true,
    workspaceDir: dir,
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const hub = createHub({
    dsh: {},
    services: (name) => (name === 'database' ? db : undefined),
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call() {
        return { message_id: 1 }
      },
    },
  })
  t.after(() => {
    hub.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return Object.assign(hub, { db })
}

const localDay = (at = Date.now()) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

test('同一天的流水写入后立即可读', async (t) => {
  const hub = await setup(t)
  const day = localDay()
  assert.equal(await hub.logChat('private:1#qq/adapter-onebot', '用户', '第一条', '1'), true)
  const first = hub.chatLogOf(day)
  const second = hub.chatLogOf(day)
  assert.equal(first.length, 1)
  assert.deepEqual(
    second.map((r) => r.text),
    ['第一条'],
  )

  assert.equal(await hub.logChat('private:1#qq/adapter-onebot', '用户', '第二条', '1'), true)
  const third = hub.chatLogOf(day)
  assert.equal(third.length, 2)
  assert.deepEqual(
    third.map((r) => r.text),
    ['第一条', '第二条'],
  )
})

test('忘记和删除流水立即生效', async (t) => {
  const hub = await setup(t)
  const day = localDay()
  await hub.logChat('private:9#qq/adapter-onebot', '用户', '这句话以后别记住', '9')
  const before = hub.chatLogOf(day)
  assert.equal(before.length, 1)

  assert.ok((await hub.forgetChatLog('9', '别记住')) >= 1)
  const afterForget = hub.chatLogOf(day)
  assert.equal(afterForget.length, 1)
  assert.ok(afterForget[0].forgottenAt > 0)

  await hub.deleteChatLog(day)
  assert.deepEqual(hub.chatLogOf(day), [])
})

test('重启时分别恢复每个账号与主人的最近活动，支持非数字 ID', async (t) => {
  const writer = await setup(t)
  const owners = [
    { platform: 'matrix', userId: 'alex' },
    { platform: 'matrix', botId: 'home', userId: 'sam' },
  ]
  const cfg = normalize({ owners, workspaceDir: process.env.AURABOT_DATA_DIR })
  const time = Date.now() - 10000
  const rows = [
    ['private:sam#matrix/home', 'bot', 0],
    ['private:alex#matrix/home', 'alex', 1],
    ['private:sam#matrix/home', 'sam', 2],
    ['private:alex#matrix/home', 'bot', 3],
    ['private:alex#matrix/home', 'bot', 4],
    ['private:alex#matrix/work', 'alex', 5],
    ['private:alex#telegram/home', 'alex', 6],
  ]
  const messages = ['发给主人 sam', '早餐苹果', '出发时间', '明天徒步', '忘记帆船', '会议安排', '晚安']
  for (const [room, who, delta] of rows)
    await writer.logChat(room, who, messages[delta], who === 'bot' ? '' : who, { at: time + delta })
  await writer.forgetChatLog('alex', messages[4], 'private:alex#matrix/home')
  for (const [platform, botId, lastOwner, lastPrivate] of [
    ['matrix', 'home', time + 2, time + 3],
    ['matrix', 'work', time + 5, time + 5],
    ['telegram', 'home', 0, time + 6],
  ]) {
    const hub = createHub({
      services: (name) => (name === 'database' ? writer.db : undefined),
      scope: { platform, botId },
      dsh: {},
      getConfig: () => cfg,
      log: { info() {}, warn() {}, debug() {} },
    })
    try {
      assert.equal(hub.lastOwnerChatAt, lastOwner)
      assert.equal(hub.lastPrivateAt('alex'), lastPrivate)
      assert.equal(
        hub.lastBotToOwner.text,
        platform === 'matrix' && botId === 'home' ? messages[0] : '',
        '账号单独绑定了主人时，后续发给平台管理员的私聊不能覆盖主人记录',
      )
    } finally {
      hub.dispose()
    }
  }
})

test('恢复联系状态按聊天标识和当前登录过滤，同一机器人换号后不沿用旧状态', async t => {
  const writer = await setup(t)
  const room = 'private:alex#qq/adapter-onebot'
  const cfg = normalize({ owners: [{ platform: 'qq', userId: 'alex' }] })
  const account = { selfId: 'B' }
  const make = (uuid, bot, instance) => {
    const hub = createHub({
      instance, instanceUuid: uuid, bot: () => bot, dsh: {}, getConfig: () => cfg,
      services: name => name === 'database' ? writer.db : undefined,
      log: { info() {}, warn() {}, debug() {} },
    })
    t.after(() => hub.dispose())
    return hub
  }
  const time = Date.now() - 10000
  for (const [uuid, selfId, offset] of [['current', 'B', 1], ['other', 'B', 3], ['current', 'A', 5], [undefined, 'B', 7]]) {
    const source = make(uuid, { selfId })
    await source.logChat(room, 'alex', '你好', 'alex', { at: time + offset })
    await source.logChat(room, 'bot', String(offset), '', { at: time + offset + 1 })
  }
  const hub = make('current', account, 'second')
  const expect = offset => {
    assert.equal(hub.lastOwnerChatAt, offset ? time + offset : 0)
    assert.equal(hub.lastPrivateAt('alex'), offset ? time + offset + 1 : 0)
    assert.equal(hub.lastBotToOwner.text, offset ? String(offset) : '')
  }
  expect(1)
  account.selfId = 'A'
  expect(5)
  account.selfId = 'unknown'
  expect(0)
  account.selfId = 'B'
  expect(1)
  assert.equal(make('primary', account).lastBotToOwner.text, '7')
  hub.dispose()
  expect(0)
})

test('同号用户撤回只标记本机器人的私聊和本人发言', async (t) => {
  const hub = await setup(t)
  const own = 'private:42#matrix/home'
  const rows = [
    [own, '42'],
    ['group:1#matrix/home', '42'],
    ['channel:1#matrix/home', '99'],
    ['private:42#matrix/work', '42'],
    ['private:42#telegram/home', '42'],
  ]
  for (const [room, uid] of rows) await hub.logChat(room, uid, '周末露营', uid)
  await assert.rejects(() => hub.forgetChatLog('99', '露营', own))
  assert.equal(await hub.forgetChatLog('42', '露营', own), 2)
  assert.deepEqual(
    hub
      .chatLogOf(localDay())
      .filter((r) => r.forgottenAt)
      .map((r) => r.chatId)
      .sort(),
    rows
      .slice(0, 2)
      .map((r) => r[0])
      .sort(),
  )
})

test('不同天的流水互不串数据', async (t) => {
  const hub = await setup(t)
  const now = Date.now()
  const yesterday = localDay(now - 86400_000)
  const today = localDay(now)
  await hub.logChat('private:1#qq/adapter-onebot', '用户', '昨天的话', '1', { at: now - 86400_000 })
  await hub.logChat('private:1#qq/adapter-onebot', '用户', '今天的话', '1', { at: now })
  const a = hub.chatLogOf(yesterday)
  const b = hub.chatLogOf(today)
  assert.deepEqual(
    a.map((r) => r.text),
    ['昨天的话'],
  )
  assert.deepEqual(
    b.map((r) => r.text),
    ['今天的话'],
  )
  assert.deepEqual(
    hub.chatLogOf(yesterday).map((r) => r.text),
    ['昨天的话'],
  )
})

test('按日迁移独立回滚并保留原件，另一连接提交后读取最新流水', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-daily-migration-'))
  const today = '2026-11-27',
    previous = '2026-11-26'
  const file = join(dir, previous + '.jsonl')
  const line = JSON.stringify({ t: 1, text: '历史' })
  writeFileSync(file, line + '\n{')
  const db = await testDatabase(t)
  t.after(() => cleanupDir(dir))
  await assert.rejects(messageLogOf(db, '', dir), /第 2 行/)
  assert.equal(existsSync(file), true)
  writeFileSync(file, line)
  const store = await messageLogOf(db, '', dir)
  await store.append(today, { t: 9, text: '新消息' })
  await db.create('chat_journal', {
    scope: '',
    day: previous,
    at: 0,
    payload: { t: 0, text: '补录' },
  })
  assert.deepEqual(
    (await store.read(previous)).map((r) => r.text),
    ['补录', '历史'],
  )
  await assert.rejects(
    store.mutate(previous, (row) => {
      if (row.t === 0) throw Error('撤销本次修改')
      return { ...row, text: '改动' }
    }),
    /撤销/,
  )
  assert.deepEqual(
    (await store.read(previous)).map((r) => r.text),
    ['补录', '历史'],
  )
  await store.remove(previous)
  assert.deepEqual(await store.days(), [today])
})
