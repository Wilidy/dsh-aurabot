import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { inputRejected } from '../../packages/modules/chat/session/rejection.ts'
import { inRange, overlap } from '../../src/core/bot/adapter-range.ts'

test('仅明确的输入拒绝进入恢复，输出、空回复、鉴权、限流、超时不丢输入', () => {
  for (const code of ['SensitiveContentDetected', 'InputImageSensitiveContentDetected', 'InputContentRejected'])
    assert.equal(inputRejected({ failure: { error: { code } } }), true)
  for (const message of ['OutputSensitiveContentDetected', 'output: SensitiveContentDetected', 'timeout',
    'content_filter', '401', '429', 'empty response', '500 server error'])
    assert.equal(inputRejected({ error: { message } }), false)
  const a = { mode: 'allow', channels: ['1'], private: false }
  const b = { mode: 'exclude', channels: ['1'], private: true }
  assert.equal(overlap(a, b), false)
  assert.equal(overlap(a, a), true)
  assert.equal(inRange(a, 'private', '1'), false)
  assert.equal(inRange(b, 'private', '1'), true)
  assert.equal(inRange(b, 'channel', '1'), false)
})

test('同一 OneBot 账号多开，分群隔离、重合群只回复一次并在拒绝后恢复', { timeout: 125000 }, async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'ab-isolation-'))
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'ws')
  const selfId = '20000002', userId = '10000001'
  const mock = await startMockOneBot({ selfId })
  const ids = [randomUUID(), randomUUID()]
  const bots = ids.map(id => 'adapter-onebot@' + id)
  const fake = createFakeDsh({ brain: async ({ text }) => text.includes('拒绝样本')
    ? { failure: { code: 'SensitiveContentDetected' } }
    : '<message>正常答复</message>' })
  t.after(async () => { await fake.dispose(); await mock.close() })
  const dir = join(root, 'modules', 'range-probe')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'range-probe', main: 'index.mjs', aurabot: { api: 3 } }))
  writeFileSync(join(dir, 'index.mjs'), "export function apply(ctx) { const seen=[]; ctx.on('before-parse', s => { seen.push([s.botId,s.channelId,s.messageId]) }); ctx.server.get('/seen', () => ({seen})) }")
  const seen = async () => (await fake.call('/ext/range-probe/seen')).json().seen
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true,
    owners: bots.map(botId => ({ platform: 'qq', botId, userId })),
    inboundAccess: { allBots: bots.map(botId => ({ platform: 'qq', botId })) },
    adapterRanges: Object.fromEntries(bots.map((key, i) => [key, { mode: 'allow', channels: [String(777 + i), '779'], private: i === 0 }])),
    modules: { 'range-probe': { enabled: true }, 'adapter-onebot': { enabled: true, baseDisabled: true, instanceBotIds: bots } },
    ext: { 'adapter-onebot': { instances: ids.map(id => ({ id, enabled: true, config: {
      selfId, wsUrl: mock.wsUrl, wsToken: mock.token, connectionMode: 'external',
    } })) } },
    chat: { seedHistory: true, maxInputWaitSec: 1 },
    conversationContext: { enabled: true }, merge: { enabled: false },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    stickers: { autoChance: 0, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function until(fn) {
    for (let i = 0; i < 150; i++) { if (fn()) return; await delay(80) }
    assert.fail(JSON.stringify({ sockets: mock.connected(), turns: fake.turns.map(x => x.inputText.slice(0, 70)), logs: fake.logs.slice(-8) }).slice(-1800))
  }
  await until(() => bots.every(id => app.bots.get(id, 'qq')?.status === 'online'))
  assert.equal(mock.connected(), 2)
  const [first, other] = bots.map(id => app.bots.get(id, 'qq'))
  assert.equal(first.selfId, other.selfId)
  assert.notEqual(first.id, other.id)
  assert.notEqual(app.stickers.of(first), app.stickers.of(other))
  const sends = () => mock.sent('send_group_msg')
  assert.equal((await other.sendMessage('777', '越界')).ok, false)
  assert.equal((await other.sendPrivateMessage(userId, '越界')).ok, false)
  assert.equal(sends().length, 0)
  mock.state.history = []
  function say(group_id, message_id, text) {
    const event = { message_type: 'group', group_id, user_id: Number(userId), message_id,
      time: Math.floor(Date.now() / 1000), sender: { user_id: Number(userId), nickname: '测试者' },
      message: [...(message_id === 20 ? [{ type: 'reply', data: { id: '19' } }] : []), { type: 'at', data: { qq: selfId } }, { type: 'text', data: { text } }] }
    mock.state.history.push(event)
    mock.push(event)
  }
  say(999, 1, '范围外')
  say(777, 2, '晴天出发')
  await until(() => sends().length === 1)
  say(778, 3, '雨天回家')
  await until(() => sends().length === 2)
  assert.deepEqual(sends().map(c => String(c.params.group_id)), ['777', '778'])
  assert.deepEqual(await seen(), [[bots[0], '777', '2'], [bots[1], '778', '3']])
  const [a, b] = fake.turns
  assert.notEqual(a.sessionId, b.sessionId)
  assert.doesNotMatch(b.userText, /晴天出发|范围外/)
  for (let i = 0; i < 3; i++) {
    say(777, 10 + i, '拒绝样本' + i)
    await until(() => fake.ctx.workspaceRegistry.archivedSessionIds.length === i + 1)
    assert.equal(fake.turns.length, 3 + i)
    assert.doesNotMatch(fake.turns.at(-1).userText, new RegExp('拒绝样本' + (i - 1)))
  }
  assert.equal(sends().length, 2)
  await until(() => mock.sent('send_private_msg').length === 1)
  say(777, 16, '回到正常话题')
  await until(() => sends().length === 3)
  const clean = fake.turns.at(-1)
  assert.notEqual(clean.sessionId, a.sessionId)
  assert.doesNotMatch(clean.userText + clean.ctxText, /拒绝样本|雨天回家/)
  say(778, 17, '另一个群继续')
  await until(() => sends().length === 4)
  assert.equal(fake.turns.at(-1).sessionId, b.sessionId)
  assert.equal(fake.turns.length, 7)
  say(779, 18, '两个实例的公共频道')
  await until(() => sends().length === 5)
  await delay(350)
  const shared = fake.turns.slice(7)
  assert.equal(shared.length, 1, '同群同账号同一条事件只运行一次模型')
  assert.equal(sends().length, 5)
  assert.deepEqual(
    (await seen())
      .slice(-2)
      .map((x) => x[0])
      .sort(),
    [...bots].sort(),
  )
  say(777, 19, '拒绝样本单次')
  await until(() => fake.ctx.workspaceRegistry.archivedSessionIds.length === 4)
  say(777, 19, '拒绝样本单次')
  say(777, 20, '下一轮可以正常回复')
  await until(() => sends().length === 6)
  const next = fake.turns.at(-1)
  assert.match(next.userText + next.ctxText, /回到正常话题|晴天出发/)
  assert.doesNotMatch(next.userText + next.ctxText, /拒绝样本/)
  assert.equal(mock.sent('send_private_msg').length, 1)
  assert.equal(fake.turns.length, 10)
})
