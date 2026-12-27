import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'

test('面板保存后两个 OneBot 实例在同一群内分别按自己的 @ 规则接话，恢复继承无需重启', { timeout: 65000 }, async t => {
  const root = tempV2Dir(join(tmpdir(), 'ab-adapter-replies-'))
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'ws')
  const userId = '10000001'
  const bots = []
  const fake = createFakeDsh({ brain: async () => '<message>收到</message>' })
  t.after(async () => {
    await fake.dispose()
    for (const bot of bots) await bot.mock.close()
  })
  for (const selfId of ['20000001', '20000002']) {
    const id = randomUUID()
    bots.push({ selfId, id, botId: 'adapter-onebot@' + id, mock: await startMockOneBot({ selfId }) })
  }
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    setupDone: true, enabled: true,
    owners: bots.map(({ botId }) => ({ platform: 'qq', botId, userId })),
    inboundAccess: { allBots: bots.map(({ botId }) => ({ platform: 'qq', botId })) },
    modules: { 'adapter-onebot': { enabled: true, baseDisabled: true, instanceBotIds: bots.map(b => b.botId) } },
    ext: { 'adapter-onebot': { instances: bots.map(({ id, selfId, mock }) => ({
      id, enabled: true, config: { selfId, wsUrl: mock.wsUrl, wsToken: mock.token, connectionMode: 'external' },
    })) } },
    group: { proactiveEnabled: false, engagedEnabled: false },
    stickers: { autoChance: 0, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function until(fn) {
    for (let i = 0; i < 200; i++) {
      if (fn()) return
      await delay(80)
    }
    assert.fail(JSON.stringify(fake.logs.slice(-6)))
  }
  await until(() => bots.every(b => app.bots.get(b.botId, 'qq')?.status === 'online'))
  const sent = () => bots.map(b => b.mock.sent('send_group_msg').length)
  for (const [index, bot] of bots.entries()) {
    const adapterChat = { [bot.botId]: { chat: { triggers: { mention: false } } } }
    const result = (await fake.call('/save', { adapterChat })).json()
    assert.ok(result.ok, result.message)
    assert.deepEqual((await fake.call('/panel/config')).json().config.adapterChat, adapterChat)
    for (const { selfId, mock } of bots) {
      mock.push({ message_type: 'group', group_id: 777, user_id: Number(userId), message_id: 20 + index,
        time: Math.floor(Date.now() / 1000), sender: { user_id: Number(userId), nickname: '测试者' },
        message: [{ type: 'at', data: { qq: selfId } }, { type: 'text', data: { text: '你好' + index } }] })
    }
    await until(() => sent()[1 - index] === 1)
    assert.deepEqual(sent(), index === 0 ? [0, 1] : [1, 1])
  }
  assert.equal(fake.turns.length, 2)
})
