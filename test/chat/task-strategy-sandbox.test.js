import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { createSessionBindings } from '../../packages/modules/chat/session/bindings.ts'
import { normalize } from '../../src/core/config/index.ts'

test('按 DSH 继承工具规则切换主会话的可见工具，混合发言时收回本机工具', t => {
  const cfg = normalize({ enabled: true, owners: [{ platform: 'qq', userId: '10001' }], group: { ownerTools: 'owner' } })
  const chat = { kind: 'group', chatId: 'group:123#qq/adapter-onebot', groupId: '123' }
  const session = { platformTurn: true, participantRanks: [5], userId: '10001', messageId: 'm',
    sourceMessage: () => ({ userId: '10001', authority: 5 }) }
  const inherited = ['pwsh', 'read', 'grep', 'web_search', 'subagent', 'spawn_teammate', 'schedule']
  const local = new Set(), filters = new Set()
  const tools = {
    register({ name }) {
      local.add(name)
      return () => local.delete(name)
    },
    restrict({ allow, deny = [] }) {
      if (allow?.some(name => !inherited.includes(name)))
        throw Error('unknown tool; known inherited tools: ' + inherited.join(', '))
      const filter = name => (!allow || allow.includes(name)) && !deny.includes(name)
      filters.add(filter)
      return () => filters.delete(filter)
    },
  }
  const agent = { id: 'main', ctx: { tools, systemPrompt: { section: () => () => {} } } }
  const bindings = createSessionBindings({
    getConfig: () => cfg, sessionFor: () => session, assertActive() {}, botSelfId: () => '888',
    log: { info() {}, warn: assert.fail }, turnGuard: {}, outbound: {}, turnState: new Map(),
    buildTools: () => ['task', 'draw_image', 'load_tools'].map(name => ({ name: 'aura-tool-' + name })),
  })
  t.after(() => bindings.dispose())
  for (const [mode, owner] of [['auto', true], ['delegate', true], ['main', true], ['auto', false], ['auto', true]]) {
    cfg.taskStrategy = mode
    session.participantRanks = owner ? [5] : [5, 1]
    bindings.mount(agent, chat, 'group-full')
    bindings.applyGroupGate('main', owner)
    const native = inherited.filter(name => [...filters].every(filter => filter(name)))
    assert.deepEqual(native, owner ? ['pwsh', 'read', 'grep', 'web_search'] : [])
    assert.equal(local.has('aura-tool-task'), true)
    assert.equal(local.has('aura-tool-load_tools'), true)
    assert.ok(local.has('aura-tool-draw_image'))
  }
})

test('旧任务策略失效，沙盒主人委派权限可独立撤销', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'task-strategy-'))
  process.env.AURABOT_DATA_DIR = root
  const checks = []
  const fake = createFakeDsh({ brain: async ({ toolNames }) => {
    const agent = [...fake.agents.values()].find(a => a.tools.size)
    const denied = [...fake.ctx.guards].map(guard => guard({ agent, name: 'bash' })).filter(Boolean)
    const pluginDenied = [...fake.ctx.guards].some(guard => guard({ agent, name: 'aura-tool-draw_image' }))
    checks.push([toolNames.includes('aura-tool-task'), !denied.length, !pluginDenied,
      toolNames.includes('aura-tool-load_tools'), toolNames.length, denied])
    return '<message>测试完成</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  const file = join(root, 'config.json')
  writeFileSync(file, JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'), owners: [{ platform: 'sandbox', userId: 'admin' }],
    ownerLevel: 'full', chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i = 0; i < 150; i++) {
      const r = await read()
      if (r) return r
      await delay(100)
    }
    assert.fail(JSON.stringify({ checks, logs: fake.logs.slice(-8) }).slice(-1300))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  assert.equal(app.getConfig().taskStrategy, undefined)
  assert.equal((await fake.call('/save', { permissions: { level5: [] } })).json().ok, false)
  fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
  for (const [mode, delegation, direct, separateTasks = false] of [
    ['delegate', true, true], ['auto', true, true], ['main', false, true],
    ['auto', true, false, true], ['main', false, false, true], ['delegate', true, true],
  ]) {
    const permissions = structuredClone(app.getConfig().permissions)
    permissions.level5 = permissions.level5.filter(k => k !== 'delegation')
    if (delegation) permissions.level5.push('delegation')
    const saved = (await fake.call('/save', { permissions, separateTasks, taskStrategy: mode, timeZone: 'Asia/Shanghai' })).json()
    assert.ok(saved.ok, saved.message)
    const config = app.getConfig()
    assert.equal(config.separateTasks, separateTasks)
    assert.equal(config.timeZone, 'Asia/Shanghai')
    assert.equal(config.taskStrategy, undefined)
    const n = checks.length
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', channelId: 'admin', userId: 'admin', text: '检查任务 ' + n }) })
    assert.equal(response.status, 200)
    await wait(async () => (await (await fetch(url + '/_sandbox/state')).json()).messages
      .filter(m => m.direction === 'out').length > n)
    assert.deepEqual(checks[n].slice(0, 3), [delegation, direct, true], mode + JSON.stringify(checks))
    if (delegation) assert.equal(checks[n][3], true)
  }
})
