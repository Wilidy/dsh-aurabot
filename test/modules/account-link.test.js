import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createTransport } from '../../packages/app/runtime/transport.ts'
import { normalize } from '../../src/core/config/index.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { containsLinkCode, redeemLinkCode } from '../../src/core/store/link-codes.ts'
import { redact } from '../../src/core/support/log/redact.ts'
import { accountLinkTool } from '../../packages/modules/database/link-tool.ts'
import { openDatabase } from '../../packages/modules/database/transfer.ts'
import { openIdentityGroups } from '../../packages/modules/database/store.ts'

test('跨平台身份工具只能由本人私聊操作，验证码限目标平台、单次使用且不转移权限', async t => {
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'aurabot-link-'))
  const cfg = normalize({ enabled: true, owners: [
    { platform: 'qq', botId: 'q', userId: 'a' },
    { platform: 'telegram', botId: 't', userId: 'owner' },
  ] })
  const directory = createIdentityDirectory(() => ':memory:', () => cfg)
  const runtime = await openDatabase({ path: ':memory:' }, ':memory:', directory)
  t.after(async () => {
    await runtime.close()
    directory.close()
  })
  const database = await openIdentityGroups(runtime.service, ':memory:')
  const source = { platform: 'qq', id: 'a' }
  const target = { platform: 'telegram', id: 'b' }
  const room = { ...source, kind: 'private', botId: 'q' }
  const targetKey = { ...target, kind: 'user', botId: 't' }
  for (const { platform, botId, id } of [room, targetKey])
    await directory.observe({ platform, botId }, { type: 'private', userId: id, channelId: id })
  const original = directory.level(targetKey)
  let sent = ''
  const bot = {
    id: 'q', platform: 'qq', selfId: 'self', status: 'online',
    async sendPrivateMessage(id, text) {
      assert.equal(id, 'a')
      sent = text
      return ['message-id']
    },
  }
  const ctx = {
    signal: new AbortController().signal, defineTool: tool => tool,
    bots: { get: () => bot, list: () => [bot, { platform: 'telegram', id: 't', status: 'online' }] },
  }
  const session = {
    platformTurn: true, userId: 'a', authority: 5, bot, participantRanks: [5],
    messageId: '1', sourceMessage: id => id === '1' ? { userId: 'a' } : undefined,
  }
  const build = (where = room, actors = ['a']) =>
    accountLinkTool(ctx, directory, database, where, { actors: () => actors, session })
  assert.equal(build({ ...room, kind: 'group' }), undefined)
  assert.equal(build(room, ['other']), undefined)
  const tool = build()
  assert.ok(tool.summary)
  const call = actions => tool.execute({ actions, platform: 'telegram' })
  const issue = async () => {
    const result = await call('generate_code')
    assert.equal(result.ok, true)
    assert.equal(containsLinkCode(JSON.stringify(result)), false)
    assert.equal(containsLinkCode(sent), true)
    assert.equal(containsLinkCode(redact(sent)), false)
    return sent.match(/AL-[0-9a-f]{24}/)[0]
  }
  const redeem = (code, user = target) => redeemLinkCode(directory, code, user)
  assert.deepEqual((await call('query')).accounts, [])
  const old = await issue()
  const code = await issue()
  assert.equal(await redeem(old), false)
  assert.equal(await redeem(code, source), false)
  assert.equal(await redeem(code + 'x'), false)
  const replies = []
  const receiver = {
    platform: 'telegram', id: 't', selfId: 'tg-self', status: 'online',
    async sendPrivateMessage(id, text) { replies.push({ id, text }) },
  }
  const transport = createTransport({
    getConfig: () => cfg, directory, log: { error: assert.fail, warn: assert.fail },
    emit: assert.fail, beforeMessage: assert.fail, respond: assert.fail,
  })
  t.after(() => transport.closeQuoteHistory())
  transport.botRegistry.add(receiver)
  const send = (type = 'private', fromAdapter = true, isBot = false) =>
    transport.dispatchInbound(receiver, {
      type, channelId: target.id, userId: target.id, content: code, author: { isBot },
    }, fromAdapter)
  await send('group')
  await send('private', false)
  await send('private', true, true)
  cfg.inboundAccess.blockedUsers.push({ platform: 'telegram', botId: 't', id: 'b', enforced: true })
  await send()
  cfg.inboundAccess.blockedUsers.pop()
  assert.deepEqual(replies, [])
  assert.deepEqual((await call('query')).accounts, [])
  await send()
  assert.equal(replies[0].id, 'b')
  assert.match(replies[0].text, /已关联/)
  assert.equal(await redeem(code), false)
  assert.deepEqual((await call('query')).accounts, [target])
  assert.equal(directory.level(targetKey), original)
  assert.equal(cfg.owners.length, 2)
  await assert.rejects(database.linkVerified({ ...source, id: 'other' }, target), /其他身份/)
  assert.deepEqual(await database.linked('qq', 'other', 'telegram'), [])
  const expired = await issue()
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(300001)
  assert.equal(await redeem(expired), false)
  const revoked = await issue()
  cfg.inboundAccess.blockedUsers.push({ platform: 'qq', botId: 'q', id: 'a', enforced: true })
  assert.equal(await redeem(revoked), false)
  cfg.inboundAccess.blockedUsers.pop()
  const offline = await issue()
  bot.status = 'offline'
  assert.equal(await redeem(offline), false)
  bot.status = 'online'
  session.messageId = 'forged'
  assert.equal((await call('query')).ok, false)
  assert.equal((await call('generate_code')).ok, false)
})
