import { loadConfig } from '../../src/core/config/index.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { cleanupDir } from '../helpers/cleanup.js'

const OWNER = '10000001',
  G = '30000003'
test('主人会话工具修改可持久化、面板能读、旧草稿不能覆盖，其他会话不挂工具', async (t) => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-group-settings-session-'))
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'workspace')
  const adapter = 'adapter-onebot'
  const key = JSON.stringify(['qq', 'group', G])
  const gateway = await startMockOneBot()
  t.after(() => gateway.close())
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      owners: [{ platform: 'qq', botId: adapter, userId: OWNER }],
      allow: { groups: [G] },
      voice: { enabled: false },
      modules: { [adapter]: { enabled: true } },
      ext: { [adapter]: { selfId: '20000002', wsUrl: gateway.wsUrl, wsToken: gateway.token } },
    }),
  )
  const fake = createFakeDsh({
    brain: async ({ text, callTool, toolNames }) => {
      const owner = !text.includes('不是主人')
      assert.equal(toolNames.includes('aura-tool-group_settings'), owner)
      const result = await callTool('aura-tool-group_settings', {
        action: 'set',
        group_id: G,
        proactive: false,
        engaged: true,
      })
      if (owner) assert.equal(result.ok, true, result.message)
      else assert.equal(result, null)
      return ''
    },
  })
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  t.after(async () => {
    fake.dispose()
    await app.dispose?.()
    cleanupDir(root)
  })
  await app.ready
  const deadline = Date.now() + 5000
  while (app.bots.get(adapter, 'qq')?.status !== 'online' && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(app.bots.get(adapter, 'qq')?.status, 'online')
  const old = (await fake.call('/state')).json().config
  const ownerChat = {
    kind: 'private',
    userId: OWNER,
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    nickname: '主人',
    groupId: '',
  }
  await app.hub.pushToSession(
    ownerChat,
    [{ type: 'text', text: `群 ${G} 不主动插话，窗口里可以接话` }],
    OWNER,
  )
  const current = (await fake.call('/state')).json().config
  assert.deepEqual(current.chatRooms[key]?.group, { proactiveEnabled: false, engagedEnabled: true })
  assert.deepEqual(current.allow, old.allow)
  assert.deepEqual(loadConfig().chatRooms, current.chatRooms)
  assert.equal(fake.turns.at(-1).toolCalls[0].name, 'aura-tool-group_settings')
  const conflict = (
    await fake.call('/save', {
      chatRooms: old.chatRooms,
      _groupSettingsBase: { chatRooms: old.chatRooms },
    })
  ).json()
  assert.equal(conflict.code, 'group_settings_conflict')
  assert.deepEqual(app.getConfig().chatRooms, current.chatRooms)
  await app.hub.pushToSession(ownerChat, [{ type: 'text', text: '不是主人尝试修改' }], '10000002')
  assert.deepEqual(app.getConfig().chatRooms, current.chatRooms)
  assert.equal(fake.turns.at(-1).toolCalls[0].result.ok, false)
  const { createMutes } = await import('../../src/chat/policy/mutes.ts')
  createMutes().set(`group:${G}#qq/adapter-onebot`, 0)
  const pausedFile = readFileSync(dataDir('mutes.json'), 'utf8')
  const read = (
    await fake.call('/modules/tool', {
      as: 'owner',
      kind: 'private',
      name: 'group_settings',
      args: { action: 'get', group_id: G },
    })
  ).json()
  assert.equal(read.ok, true, read.message)
  assert.equal(read.result.ok, true, read.result.message)
  assert.equal(read.result.state.reply_paused, true)
  assert.match(read.result.message, /已暂停聊天/)
  assert.deepEqual(read.sent, [])
  assert.equal(readFileSync(dataDir('mutes.json'), 'utf8'), pausedFile, '查看不改暂停记录')
  for (const q of ['as=other&kind=private', 'as=owner&kind=group']) {
    const list = (await fake.call('/modules/tools?' + q)).json().list
    assert.ok(!list.some((x) => x.name === 'aura-tool-group_settings'))
  }
})
