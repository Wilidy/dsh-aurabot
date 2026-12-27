import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'

test('同一 QQ 的三个 OneBot 实例分别绑定主人，私聊广播只绑定签发验证码的实例', async t => {
  const root = tempV2Dir(join(tmpdir(), 'ab-owner-instances-'))
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'ws')
  const selfId = '20000002', userId = '10000001'
  const mock = await startMockOneBot({ selfId })
  const fake = createFakeDsh({})
  t.after(async () => { await fake.dispose(); await mock.close() })
  const ids = [randomUUID(), randomUUID()]
  const config = { selfId, wsUrl: mock.wsUrl, wsToken: mock.token, connectionMode: 'external' }
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true,
    modules: { 'adapter-onebot': { enabled: true } },
    ext: { 'adapter-onebot': { ...config, instances: ids.map(id => ({ id, enabled: true, config })) } },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (path, body) => (await fake.call(path, body)).json()
  const wait = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return
      await delay(50)
    }
    assert.fail('等待超时，在线连接数 ' + mock.connected() + '，确认私聊数 ' + mock.sent('send_private_msg').length)
  }
  const accounts = async () => (await call('/panel/adapters')).connections.filter(row =>
    row.platform === 'qq' && row.status === 'online' && row.selfId === selfId)
  await wait(async () => (await accounts()).length === 3)
  const bots = await accounts()
  const bound = []
  for (const bot of bots) {
    const ticket = await call('/panel/connect/owner', {
      action: 'issue', platform: 'qq', instance: bot.instance, selfId, botId: bot.id,
    })
    assert.equal(ticket.ok, true, ticket.message)
    assert.ok(fake.logs.some(line => line.includes('qq/' + bot.id + ' · 已生成验证码')))
    mock.push({
      message_type: 'private', sub_type: 'friend', message_id: bound.length + 1,
      user_id: Number(userId), sender: { user_id: Number(userId), nickname: '测试者' },
      message: [{ type: 'text', data: { text: ticket.code } }],
    })
    bound.push(bot.id)
    await wait(() => mock.sent('send_private_msg').length >= bound.length)
    assert.ok(fake.logs.some(line => line.includes('qq/' + bot.id + ' · 已收到私聊，已识别验证码格式')))
    assert.ok(fake.logs.every(line => !line.includes(ticket.code)))
    const { owners } = await call('/panel/adapters')
    assert.deepEqual(owners.map(row => row.botId).sort(), [...bound].sort())
    assert.ok(owners.every(row => row.userId === userId && row.role === 5))
  }
  assert.equal(mock.sent('send_private_msg').length, 3)
  assert.equal(fake.logs.filter(line => line.includes('绑定主人成功')).length, 3)
  assert.equal(fake.turns.length, 0)
})
