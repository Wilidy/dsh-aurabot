import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { dataDir } from '../../src/core/store/index.ts'

test('群聊回复途中启用插件，同一会话下一轮获得工具和提示词，停用后撤回', { timeout: 45000 }, async t => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-turn-plugins-'))
  const botId = 'adapter-onebot'
  const selfId = '20000002'
  const owner = '10000001'
  const group = '555'
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'ws')
  const gateway = await startMockOneBot({ selfId })
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const rounds = []
  const fake = createFakeDsh({
    async brain({ inputText, offeredTools, ctxText, callTool }) {
      if (!inputText?.includes('轮次验证')) return '<message>收到</message>'
      const definitions = await offeredTools(true)
      const menu = definitions.find((tool) => tool.name === 'aura-tool-load_tools')?.description ?? ''
      const round = { tools: definitions.map((tool) => tool.name), menu, ctxText }
      rounds.push(round)
      if (rounds.length === 1) {
        entered.resolve()
        await resume.promise
      }
      if (rounds.length === 2) {
        round.load = await callTool('aura-tool-load_tools', { tools: ['meme_actions'] })
        round.schema = (await offeredTools(true)).find(
          (tool) => tool.name === 'aura-tool-meme_actions',
        )?.parameters
        round.result = await callTool('aura-tool-record_meme', { title: '测试词条', summary: '群聊插件测试' })
      }
      return '<message>完成第' + rounds.length + '轮</message>'
    },
  })
  t.after(async () => {
    resume.resolve()
    await fake.dispose()
    await gateway.close()
  })
  const switches = enabled => ({ 'meme-wiki': { enabled }, 'round-notes': { enabled } })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true,
    owners: [{ platform: 'qq', botId, userId: owner, role: 5 }],
    inboundAccess: { groups: [{ platform: 'qq', botId, id: group }] },
    modules: { [botId]: { enabled: true, instanceBotIds: [botId] }, ...switches(false) },
    ext: {
      [botId]: { selfId, wsUrl: gateway.wsUrl, wsToken: gateway.token },
      'meme-wiki': { autoSync: false, moegirlEnabled: false },
    },
  }))
  const dir = dataDir('modules', 'round-notes')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'round-notes', version: '1.0.0', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(dir, 'index.mjs'), `export function apply(ctx) {
    ctx.prompt.section('policy', '本轮知识库规则')
    ctx.prompt.context('facts', () => '本轮知识库资料')
  }`)
  const { apply } = await import('../../packages/app/index.ts')
  const api = apply(fake.ctx)
  await api.ready
  await t.waitFor(() => assert.equal(api.bots.get(botId, 'qq')?.status, 'online'), { timeout: 10000 })
  const send = n => gateway.push({
    message_type: 'group', sub_type: 'normal', group_id: Number(group), message_id: n,
    user_id: Number(owner), sender: { user_id: Number(owner), nickname: '主人' },
    message: [{ type: 'at', data: { qq: selfId } }, { type: 'text', data: { text: '轮次验证' + n } }],
  })
  const delivered = n => t.waitFor(() => assert.ok(gateway.sent('send_group_msg')
    .some(row => JSON.stringify(row.params.message).includes('完成第' + n + '轮'))), { timeout: 10000 })
  const toggle = async enabled => {
    const response = (await fake.call('/save', { modules: switches(enabled) })).json()
    assert.equal(response.ok, true, response.message)
    for (const id of Object.keys(switches(enabled))) assert.equal(Boolean(api.modules.running(id)), enabled, id)
  }
  send(1)
  await entered.promise
  const agent = [...fake.agents.values()].find(item => item.sections.has('aurabot:chat'))
  const mounted = () => [...agent.tools.keys(), ...agent.sections.keys(), ...agent.contexts.keys()].sort()
  const original = mounted()
  await toggle(true)
  const during = mounted()
  resume.resolve()
  await delivered(1)
  send(2)
  await delivered(2)
  assert.match(agent.tools.get('aura-tool-lookup_meme')?.description, /陌生用语/)
  await toggle(false)
  send(3)
  await delivered(3)
  const turns = fake.turns.filter(turn => turn.inputText.includes('轮次验证'))
  assert.equal(turns.length, 3)
  assert.equal(new Set(turns.map(turn => turn.sessionId)).size, 1)
  for (const [i, round] of rounds.entries()) {
    assert.equal(round.menu.includes('meme_actions'), i === 1)
    for (const name of ['lookup_meme', 'record_meme']) {
      assert.equal(round.tools.includes('aura-tool-' + name), false)
      if (i === 1) assert.ok(round.schema?.properties.actions.enum.includes(name), name)
    }
    assert.equal(round.ctxText.includes('本轮知识库规则'), i === 1)
    assert.equal(round.ctxText.includes('本轮知识库资料'), i === 1)
  }
  assert.equal(rounds[1].result?.ok, true, rounds[1].result?.message)
  assert.deepEqual(during, original, '已发出的这一轮不应中途替换工具和提示词')
})
