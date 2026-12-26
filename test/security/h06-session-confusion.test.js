import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const OWNER = '10000001'
const GUEST = '10000002'
const BOT = '20000002'
const G555 = '555'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 10000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(40)
  }
  throw new Error('等不到条件成立')
}

let mock, fake, api, dataDir

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-h06-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, 'ws')
  mkdirSync(join(dataDir, 'ws'), { recursive: true })
  const { startMockOneBot } = await import('../helpers/mock-onebot.js')
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  mock = await startMockOneBot({ selfId: BOT })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        privateUsers: [OWNER, GUEST].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
        groups: [{ platform: 'qq', botId: 'adapter-onebot', id: G555 }],
      },
      modules: { 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
      ext: {
        'adapter-onebot': {
          selfId: BOT,
          httpEnabled: true,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0, enabled: false },
      stickers: { autoChance: 0, enabled: false },
      memory: { enabled: false },
      group: { interjectChance: 0, burstMax: 50 },
      merge: { waitSec: 0.05, maxSec: 0.5, groupWaitSec: 0.05, groupMaxSec: 0.5 },
      chat: { seedHistory: false },
      model: { provider: 'fake', model: 'fake-1' },
    }),
  )

  const hang = { started: 0, resolve: null }
  fake = createFakeDsh({
    brain: async ({ text }) => {
      if (String(text).includes('H06-API')) return { failure: { code: 'PI_AI_ERROR', message: 'upstream_unavailable' } }
      if (String(text).includes('H06-HANG')) {
        hang.started++
        await new Promise((r) => {
          hang.resolve = r
        })
        return '<message>H06-旧回复（不该发出）</message>'
      }
      return '<message>H06-新回复</message>'
    },
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() => mock.connected() > 0)
  globalThis.__h06 = {
    hangRelease: () => hang.resolve && hang.resolve(),
    hangWaitStarted: (n) => until(() => hang.started >= n, 21000),
  }
})

after(async () => {
  try {
    fake?.dispose()
  } catch {}
  try {
    await mock?.close()
  } catch {}
})

const priv = (uid, t) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(uid),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(uid), nickname: uid === OWNER ? 'xiaoming' : '小七' },
  message: [{ type: 'text', data: { text: t } }],
})
const sidOf = (chatId) => api.hub.sessions()[chatId]?.sessionId || ''
const sentTexts = () => mock.sent('send_private_msg').map((c) => JSON.stringify(c.params))

test('H06-a：resetChat 归档旧会话后，旧一轮的回复不得投递到 QQ，也不得占用新会话', async () => {
  const sentBefore = mock.sent('send_private_msg').length

  mock.push(priv(GUEST, 'H06-HANG 旧一轮'))
  await globalThis.__h06.hangWaitStarted(1)
  const oldSid = sidOf(`private:${GUEST}#qq/adapter-onebot`)
  assert.ok(oldSid, '旧会话应已创建')

  assert.equal(api.hub.resetChat(`private:${GUEST}#qq/adapter-onebot`), true, 'resetChat 应成功')

  globalThis.__h06.hangRelease()
  await until(() => fake.turns.some((t) => t.sessionId === oldSid), 21000)
  await sleep(600)
  const sends = sentTexts().slice(sentBefore)
  assert.ok(!sends.some((s) => s.includes('H06-旧回复')), '旧一轮的回复不能在归档后发到 QQ')

  assert.notEqual(
    sidOf(`private:${GUEST}#qq/adapter-onebot`),
    oldSid,
    '旧会话映射已删，新消息要开新会话',
  )

  mock.push(priv(GUEST, 'H06 新一轮你好'))
  await until(
    () =>
      fake.turns.some((t) => t.sessionId !== oldSid && String(t.userText).includes('新一轮你好')),
    21000,
  )
  const newSid = sidOf(`private:${GUEST}#qq/adapter-onebot`)
  assert.notEqual(newSid, oldSid, '新消息必须用新会话')
  await until(() => sentTexts().some((s) => s.includes('H06-新回复')), 21000)
})

test('H06-b：主人私聊与白名单私聊会话互不串，跨聊天活跃不能给这个会话升权', async () => {
  mock.push(priv(GUEST, 'H06-HANG guest hang'))
  await globalThis.__h06.hangWaitStarted(2)
  const guestSid = sidOf(`private:${GUEST}#qq/adapter-onebot`)
  assert.ok(guestSid, '白名单会话应已创建')
  assert.equal(api.hub.turnHasOwner(guestSid), false, '白名单私聊挂起期间不因主人身份升权')
  assert.equal(
    api.hub.turnSendersAllOwner(guestSid),
    false,
    'turnSendersAllOwner 对白名单私聊必须是 false',
  )

  const sentBeforeOwner = mock.sent('send_private_msg').length
  mock.push(priv(OWNER, 'H06 主人在自己私聊说话'))
  await until(() => mock.sent('send_private_msg').length > sentBeforeOwner, 21000)
  const ownerSid = sidOf(`private:${OWNER}#qq/adapter-onebot`)
  assert.ok(ownerSid && ownerSid !== guestSid, '主人私聊和白名单私聊必须是两个会话')
  assert.equal(
    api.hub.chatOfSession(ownerSid),
    `private:${OWNER}#qq/adapter-onebot`,
    '主人会话映射正确',
  )
  assert.equal(
    api.hub.chatOfSession(guestSid),
    `private:${GUEST}#qq/adapter-onebot`,
    '白名单会话映射正确',
  )
  assert.equal(
    api.hub.turnSendersAllOwner(guestSid),
    false,
    '主人在别的聊天活跃，白名单会话仍不得升权',
  )

  const texts = sentTexts()
  assert.ok(
    texts.some((s) => s.includes('H06-新回复')),
    '两轮都该有回复',
  )
  globalThis.__h06.hangRelease()
  await until(() => fake.turns.filter((t) => t.sessionId === guestSid).length >= 1, 21000)
  await sleep(400)
})

test('H06：API 出错后在主人私聊窗口继续，重新核验本机工具且不继承到下一轮', async () => {
  mock.push(priv(OWNER, 'H06-API'))
  const room = `private:${OWNER}#qq/adapter-onebot`
  await until(() => fake.turns.some(r => r.sessionId === sidOf(room) && r.reply?.failure), 21000)
  const sid = sidOf(room)
  const agent = fake.agents.get(sid)
  const denied = () => api.hub.checkChatTool(sid, 'bash')
  const emit = source => fake.emit('session/event', agent.session, {
    type: 'user/message', data: { role: 'user', source, content: [{ type: 'text', text: '继续' }] },
  })
  assert.ok(denied())
  emit({ kind: 'user', principal: { kind: 'guest' } })
  assert.ok(denied())
  emit({ kind: 'user' })
  assert.equal(denied(), undefined)
  assert.equal(api.hub.checkChatTool(sid, 'pwsh'), undefined)
  assert.ok(api.hub.checkChatTool(sid, 'subagent'))
  emit({ kind: 'timer' })
  assert.ok(denied())
  emit({ kind: 'user' })
  fake.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.ok(denied())
})

test('H06-c：directOwner（面板直接打字）当轮有效，轮次结束必须清零', async () => {
  const sentBeforeC = mock.sent('send_private_msg').length
  mock.push(priv(GUEST, 'H06 第一轮'))
  await until(() => mock.sent('send_private_msg').length > sentBeforeC, 21000)
  const sid = sidOf(`private:${GUEST}#qq/adapter-onebot`)

  const agent = fake.agents.get(sid)
  assert.ok(agent, '会话 agent 应存在')
  fake.emit('session/event', agent.session, {
    type: 'user/message',
    data: { source: { kind: 'user' } },
  })
  assert.equal(api.hub.turnSendersAllOwner(sid), true, '面板直接打字当轮按主人算（#58 设计语义）')
  assert.ok(api.hub.checkChatTool(sid, 'bash'), '不能给访客私聊会话开放本机工具')

  const turnsBefore = fake.turns.filter((t) => t.sessionId === sid).length
  const sentBeforeC2 = mock.sent('send_private_msg').length
  mock.push(priv(GUEST, 'H06 第二轮'))
  await until(() => fake.turns.filter((t) => t.sessionId === sid).length > turnsBefore, 21000)
  await until(() => mock.sent('send_private_msg').length > sentBeforeC2, 21000)
  await sleep(700)
  assert.equal(api.hub.turnSendersAllOwner(sid), false, 'directOwner 不能跨轮残留')
  assert.equal(api.hub.turnHasOwner(sid), false, 'turnHasOwner 同样不能跨轮残留')
})
