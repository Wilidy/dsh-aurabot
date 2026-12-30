import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'

const selfId = '20000002'
const userId = '10000001'
const platform = 'qq'
const botId = 'adapter-onebot'
const ref = { platform, botId, selfId }
const current = room => ({ ...ref, type: 'group', room })

test('分组工作流 · 真实配置事务、会话匹配、模型工具与收发记录', { timeout: 120000 }, async t => {
  const profile = tempV2Dir(join(tmpdir(), 'aurabot-scope-'))
  for (const [key, value] of Object.entries({ AURABOT_DATA_DIR: profile, AURABOT_WORKSPACE: join(profile, '..', 'ws') })) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  const mock = await startMockOneBot({ selfId })
  const turns = []
  const toolResults = []
  const fake = createFakeDsh({ brain: async ({ text, persona, callTool, toolNames }) => {
    if (!callTool) return ''
    if (text.includes('测试范围管理')) {
      if (!toolNames.includes('aura-tool-group_settings')) await callTool('aura-tool-load_tools', { plugins: ['chat-tools'] })
      const invoke = async args => {
        const result = await callTool('aura-tool-group_settings', args)
        toolResults.push(result)
        return result
      }
      const check = channel => invoke({ action: 'test', channel_ids: [channel], user_id: userId })
      const code = result => result.message?.match(/confirm=([a-f0-9-]+)/)?.[1]
      await invoke({ action: 'groups' })
      await check('555')
      const assigned = await invoke({ action: 'assign', scope_id: second.created, channel_ids: ['556'] })
      await check('556')
      await invoke({ action: 'undo', confirm: code(assigned) })
      await check('556')
      const disable = { action: 'enable', scope_id: ordinary.created, enabled: false }
      const plan = await invoke(disable)
      const stopped = await invoke({ ...disable, confirm: code(plan) })
      await invoke({ action: 'undo', confirm: code(stopped) })
      await invoke({ action: 'create', label: '工具测试', channel_ids: ['558'] })
    }
    turns.push({ text, persona })
    return '<message>已处理</message>'
  } })
  t.after(async () => { await fake.dispose(); await mock.close() })
  const probes = ['reading-commands', 'game-events']
  const log = join(profile, '..', 'observed')
  writeFileSync(log, '')
  for (const name of probes) {
    const dir = join(profile, 'modules', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
    }))
    writeFileSync(join(dir, 'index.mjs'), [
      "import { appendFileSync } from 'node:fs'",
      'export function apply(ctx) {',
      "  let access; try { access = ctx.scopeControl } catch {}",
      "  if (access) throw Error('private management API leaked')",
      "  ctx.on('message', session => appendFileSync(" + JSON.stringify(log) +
        ", '" + name + "/' + session.channelId + '\\n'))",
      '}',
    ].join('\n'))
  }
  writeFileSync(join(profile, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true, chat: { inputWait: { mode: 'off' } },
    owners: [{ platform, botId, userId }], inboundAccess: { limitGroups: true,
      groups: ['555','556','557','558'].map(id => ({ platform, botId, id })) },
    ext: { [botId]: { httpEnabled: true, selfId, httpUrl: mock.httpUrl, wsUrl: mock.wsUrl,
      httpToken: mock.token, wsToken: mock.token } },
    adapterChat: { [botId]: { personaId: 'dafeiyu', waitMode: 'off' } },
    modules: { [botId]: { enabled: true, instanceBotIds: [botId] },
      ...Object.fromEntries(probes.map(name => [name, { enabled: true }])) },
    stickers: { autoChance: 0 }, voice: { autoChance: 0 }, group: { interjectChance: 0, engagedEnabled: false },
  }))
  let authenticated = true
  fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: authenticated ? 'owner' : 'guest' } } }) })
  const host = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await host.ready
  const call = async (path, body) => (await fake.call(path, body, { 'content-type': 'application/json' })).json()
  const until = async fn => {
    for (let retry = 0; retry < 350; retry++) {
      const match = await fn()
      if (match) return match
      await wait(70)
    }
    assert.fail(fn.toString() + ' ' + JSON.stringify(fake.logs.slice(-7)))
  }
  await call('/bots/reconnect', { instance: botId })
  await until(() => host.bots.list().find(b => b.selfId === selfId && b.status === 'online'))
  const catalog = () => call('/modules/tree')
  const before = await catalog()
  const edit = (tree, change) => call('/modules/tree/edit', {
    revision: tree.revision, configRevision: tree.configRevision, change,
  })
  const adapterId = before.instances.find(i => i.moduleId === botId).id
  const channel = channelId => ({ platform, selfId, adapterId, channelId, type: 'group' })
  const personaId = 'test-scope'
  assert.equal((await call('/persona/save', { id: personaId, body: '你是山雀阿蓝，来自山林。' })).ok, true)
  const start = await catalog()
  const rule = { field: 'channel', op: 'in', value: ['555', '557'].map(channel) }
  const change = { type: 'scope', label: '指定人格组', personaId, rule }
  const deny = await edit(start, change)
  assert.equal(deny.ok, false)
  assert.match(deny.message, /固定/)
  const save = await edit(start, { ...change, allowOverrides: true })
  assert.ok(save.ok && save.undo && save.created, JSON.stringify(save.message))
  const preview = (room, extra) => call('/permissions/effective', { current: current(room), userId, ...extra })
  authenticated = false
  assert.equal((await preview('555')).ok, false)
  authenticated = true
  const report = await preview('555')
  assert.equal(report.ok, true, report.message)
  assert.equal(report.chats[0]?.personaId, personaId, JSON.stringify(report))
  assert.equal(report.chats[0].personaSource, save.created)
  assert.equal(report.admitted, true)
  assert.equal((await preview('556')).chats[0].personaId, 'dafeiyu')
  assert.equal((await preview('556')).chats[0].personaSource, 'adapter')
  const filter = save.instances.find(row => row.groupId === save.created && row.moduleId === 'filter')
  const testFilter = { groupId: save.created, instanceId: filter.id, rule: { field: 'userId', op: 'eq', value: userId } }
  assert.equal((await preview('556', { test: testFilter })).pass, true)
  assert.equal((await preview('556', { test: testFilter, userId: 'x' })).pass, false)
  assert.equal((await preview('555', { current: { ...current('555'), selfId: 'old' } })).ok, false)
  assert.equal(turns.length, 0)
  assert.equal(mock.sent('send_group_msg').length, 0)
  const restored = await edit(save, { type: 'undo', token: save.undo })
  assert.ok(restored.ok, restored.message)
  assert.equal(restored.instances.length, start.instances.length)
  assert.equal(host.getConfig().adapterChat[botId].personaMode, undefined)
  assert.equal((await preview('555')).chats[0].personaId, 'dafeiyu')
  assert.equal((await edit(restored, { type: 'undo', token: save.undo })).ok, false)
  const second = await edit(restored, { ...change, allowOverrides: true })
  assert.ok(second.ok, second.message)
  // Ordinary plugins in a second, overlapping group must still receive events.
  const ordinary = await edit(second, { type: 'scope', label: '普通插件', rule: { ...rule, value: [channel('555')] } })
  assert.ok(ordinary.ok, ordinary.message)
  const instances = ordinary.instances.filter(i => probes.includes(i.moduleId))
  assert.equal(instances.length, 2)
  const batch = { type: 'moveInstances', groupId: ordinary.created, ids: instances.map(i => i.id) }
  assert.equal((await edit(ordinary, { ...batch, ids: [...batch.ids, adapterId] })).ok, false)
  const imported = await edit(ordinary, batch)
  assert.ok(imported.ok && imported.undo, imported.message)
  assert.equal((await edit(ordinary, batch)).ok, false)
  const undoImport = await edit(imported, { type: 'undo', token: imported.undo })
  assert.ok(undoImport.ok, undoImport.message)
  assert.ok(batch.ids.every(id => undoImport.instances.find(i => i.id === id).groupId === before.rootId))
  const moved = await edit(undoImport, batch)
  assert.ok(moved.ok, moved.message)
  const selected = await preview('555')
  assert.ok(instances.every(i => selected.instances.includes(i.id)), fake.logs.slice(-5).join('\n'))
  assert.equal(selected.chats[0].personaSource, second.created)
  const other = await preview('556')
  assert.ok(instances.every(i => !other.instances.includes(i.id)))
  assert.ok(other.filters.some(f => f.group === ordinary.created && f.pass === false))
  assert.equal(readFileSync(log, 'utf8'), '')
  assert.equal(turns.length, 0)
  const send = (room, text, mid) => mock.push({
    message_type: room ? 'group' : 'private', sub_type: room ? 'normal' : 'friend', message_id: mid,
    ...(room && { group_id: Number(room) }), user_id: Number(userId),
    sender: { user_id: Number(userId), nickname: '测试', role: 'member' },
    message: [...(room ? [{ type: 'at', data: { qq: selfId } }] : []), { type: 'text', data: { text } }],
  })
  send('555', '测试独立人格', 4401)
  await until(() => mock.sent('send_group_msg').length)
  assert.match(turns.at(-1).persona, /山雀阿蓝/)
  const receipt = async text => {
    const feed = await call('/panel/messages')
    const row = feed.rows.find(r => r.text.includes(text))
    assert.ok(row, JSON.stringify(feed))
    assert.equal(row.steps, undefined)
    return (await call('/panel/messages/elements?epoch=' + feed.epoch + '&seq=' + row.seq)).steps
  }
  const stages = await receipt('测试独立人格')
  assert.ok(stages.includes('回复已发送'), JSON.stringify(stages))
  send('556', '测试默认人格', 4402)
  await until(() => mock.sent('send_group_msg').length === 2)
  assert.doesNotMatch(turns.at(-1).persona, /山雀阿蓝/)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').sort(), probes.map(p => p + '/555').sort())
  send('', '测试范围管理', 4403)
  await until(() => toolResults.length === 10)
  for (const result of toolResults) assert.ok(result?.ok, JSON.stringify(toolResults))
  assert.match(toolResults[0].message, /指定人格组/)
  assert.match(toolResults[1].message, /test-scope/)
  assert.match(toolResults[3].message, /test-scope/)
  assert.match(toolResults[5].message, /dafeiyu/)
  assert.match(toolResults[6].message, /尚未修改/)
  assert.equal((await catalog()).groups.find(g => g.id === ordinary.created).enabled, true)
  assert.ok(instances.every(i => host.modules.status().some(m => m.id === i.moduleId && m.running)))
  assert.ok((await catalog()).groups.some(g => g.label === '工具测试'))
  assert.equal((await edit(await catalog(), { type: 'undo', token: moved.undo })).ok, false)
  assert.equal((await edit(second, { type: 'undo', token: second.undo })).ok, false)
})
