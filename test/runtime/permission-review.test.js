import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { cleanupDir } from '../helpers/cleanup.js'

test('OneBot 管理员逐次审批，主人拒绝或撤权后不能修改原件', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-role-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const file = join(dir, 'note.txt')
  const scope = { platform: 'qq', botId: 'adapter-onebot' }
  const owner = '10000001',
    admin = '10000004',
    bot = '20000002'
  const mock = await startMockOneBot({ selfId: bot })
  const replies = []
  let sendFile = false
  const fake = createFakeDsh({
    brain: async ({ callTool, toolNames }) => {
      const name = sendFile ? 'aura-tool-send_file' : 'aura-tool-edit_local_text'
      replies.push(
        toolNames.includes(name)
          ? await callTool(name, sendFile ? { file } : { file, content: 'after' })
          : { missing: true, toolNames },
      )
      return '<message>本轮结束</message>'
    },
  })
  t.after(async () => {
    await fake.dispose()
    await mock.close()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      workspaceDir: join(dir, 'workspace'),
      owners: [
        { ...scope, userId: owner, role: 5 },
        { ...scope, userId: admin, role: 4 },
      ],
      inboundAccess: {
        limitPrivate: true,
        privateUsers: [owner, admin].map((id) => ({ ...scope, id })),
      },
      chat: { maxInputWaitSec: 1 },
      voice: { enabled: false },
      files: { enabled: true, maxMB: 1, dirs: [] },
      ext: {
        'adapter-onebot': {
          httpEnabled: true,
          selfId: bot,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      modules: { 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
    }),
  )
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  writeFileSync(file, 'before')
  const call = async (path, body) => (await fake.call(path, body)).json()
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  const wait = async (fn) => {
    for (let i = 0; i < 300; i++) {
      const value = fn()
      if (value) return value
      await delay(80)
    }
    assert.fail(JSON.stringify({ waiting: String(fn), replies, logs: fake.logs.slice(-4) }))
  }
  await wait(() => app.bots.list().some((b) => b.selfId === bot && b.status === 'online'))
  const policy = app.getConfig().permissions
  const patch = { permissions: { level4: policy.level4.filter((k) => k !== 'localWrite') } }
  fake.ctx.services.connection = { admit: () => ({ peer: { principal: { kind: 'guest' } } }) }
  assert.equal((await call('/save', patch)).ok, false)
  assert.deepEqual(app.getConfig().permissions, policy)
  fake.ctx.services.connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }
  let seq = 100
  function send(id, text) {
    mock.push({
      message_type: 'private',
      sub_type: 'friend',
      user_id: Number(id),
      message_id: seq++,
      sender: { user_id: Number(id), nickname: '测试' },
      message: [{ type: 'text', data: { text } }],
    })
  }
  const messages = (id) =>
    mock.sent('send_private_msg').filter((c) => String(c.params.user_id) === id)
  const code = (n) =>
    JSON.stringify(messages(owner)[n]?.params.message ?? '').match(/同意文件 ([a-f\d]{12})/)?.[1]
  send(admin, '帮我修改文件')
  const first = await wait(() => code(0))
  assert.ok(!JSON.stringify(messages(owner)).includes(dir.split(/[\\/]/).at(-2)))
  assert.equal(replies.length, 0)
  assert.equal(readFileSync(file, 'utf8'), 'before')
  send(owner, '拒绝文件 ' + first)
  await wait(() => messages(admin).length)
  assert.equal(replies[0].ok, false)
  assert.equal(readFileSync(file, 'utf8'), 'before')
  send(admin, '再试一次')
  const second = await wait(() => code(2))
  send(owner, '同意文件 ' + second + ' ' + file)
  await wait(() => messages(admin).length >= 2)
  assert.equal(replies[1].ok, true)
  assert.equal(readFileSync(file, 'utf8'), 'after')
  assert.equal((await call('/save', patch)).ok, true)
  send(admin, '修改第三次')
  await wait(() => replies.length >= 3)
  assert.equal(replies[2].missing, true)
  assert.equal(replies[2].toolNames.includes('aura-tool-send_message'), false)
  assert.equal(messages(owner).length, 4)
  await wait(() => messages(admin).length >= 3)
  const delegatedFiles = [{ ...scope, userId: admin, directory: dir, send: true }]
  assert.equal((await call('/save', { delegatedFiles })).ok, true)
  sendFile = true
  send(admin, '把刚才的文件私发给我')
  await wait(() => replies.length === 4)
  assert.equal(replies[3].ok, true, JSON.stringify(replies[3]))
  assert.ok(messages(admin).some((row) => row.params.message.some((el) => el.type === 'file')))
  assert.equal(messages(owner).length, 4)
})
