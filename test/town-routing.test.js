// 在真实模块管理器及会话中枢上挂载两个内置模块。宿主与镇服均使用隔离夹具。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { createIdentity } from '../src/gateway/identity.js'
import { createHub } from '../src/chat/hub.js'
import { normalize, publicConfig, mergeFromPanel } from '../src/core/config.js'
import { createModules } from '../src/core/modules.js'
import townFish from '../src/modules/town-fish/index.js'
import townMcp from '../src/modules/town-mcp/index.js'

const log = { debug() {}, info() {}, warn() {}, error() {}, child() { return this } }
const http = { baseUrl: 'http://a.test', credential: 'a-token', ownerTarget: 'actor#7' }
const mcp = { baseUrl: 'http://b.test/v1/', credential: 'b-token' }
const snapshot = {
  ok: true, roomId: 1, actorId: 2, actionsEnabled: true, nearbyFishingVersion: 1, seatKind: 'action',
  members: [{ memberKind: 'actor', memberId: '7', nickname: '鱼', online: true, positionState: 'known', position: { x: 10, y: 1.5, z: 8 } }],
}

test('主人私聊复用同一条接鱼线路，面板保存、重载旧会话和重启后都不会混用凭据', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-town-'))
  const keys = ['DSH_HOME', 'AURABOT_DATA_DIR', 'AURABOT_WORKSPACE']
  const old = { ...process.env }
  const configFile = join(root, 'config.json')
  for (const k of keys) process.env[k] = join(root, k)
  let config = normalize({ setupDone: true, enabled: true, ownerQQ: '10000001', botQQ: '20000002', dryRun: true,
    workspaceDir: process.env.AURABOT_WORKSPACE, ext: { 'town-fish': http }, merge: { enabled: false } })
  const setConfig = value => {
    config = value
    writeFileSync(configFile, JSON.stringify(config))
  }
  const calls = []
  let roomId = null
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = init.body && JSON.parse(init.body)
    calls.push({ url, method: init.method, body })
    if (url === 'http://b.test/v1/mcp') {
      assert.equal(init.headers.authorization, 'Bearer b-token')
      const result = body.method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify(snapshot) }] } : {}
      return Response.json({ jsonrpc: '2.0', id: body.id, result })
    }
    assert.equal(init.headers.authorization, 'Bearer a-token')
    switch (url) {
      case 'http://a.test/v1/agent/status': return Response.json({ ok: true, roomId, seatKind: 'action' })
      case 'http://a.test/v1/agent/room':
        roomId = body.roomId
        return Response.json({ ok: true, data: { roomId, seatKind: 'action' } })
      case 'http://a.test/v1/agent/room/snapshot': return Response.json(snapshot)
      case 'http://a.test/v1/agent/actions':
        return Response.json({ ok: true, data: { actionId: body.requestId, status: 'moving' } })
      case 'http://a.test/v1/chat/send': return Response.json({ ok: true, data: { messageId: 1 } })
      case 'http://a.test/v1/agent/activity/fishing':
        return Response.json({ ok: true, data: { activityId: 5, phase: 'waiting_bite', x: body.x, y: body.y } })
      default: throw new Error('未预期的镇服路径')
    }
  })
  const seen = []
  let fishAtOwner = false
  const fake = createFakeDsh({ brain: async ({ toolNames, callTool }) => {
    seen.push(toolNames)
    if (toolNames.includes('town_enter')) {
      if (fishAtOwner) {
        await callTool('town_fish_once', { nearOwner: true, requestId: 'near-owner' })
        return '已出发'
      }
      await callTool('town_enter', { roomId: 1 })
      await callTool('town_say', { channel: 'room', text: '你好' })
      await callTool('town_fishing', { x: -15, y: 11 })
    } else if (toolNames.includes('town_observe')) await callTool('town_observe', {})
    return '收到'
  } })
  let mods
  const getConfig = () => config
  const identity = createIdentity({ dataDir: root, log })
  identity.claimOwner('qq', '10000001')
  const hub = createHub({ dsh: fake.ctx, log, identity, getConfig, buildTools: where => mods.buildTools(where),
    toolsGeneration: () => mods.generation(), onebot: { connected: true, async call() { return { message_id: 1 } } } })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  const boot = async () => {
    mods = createModules({ ctx: fake.ctx, core: { hub }, logger: log, getConfig, setConfig,
      builtins: [townFish, townMcp], version: 'test' })
    await mods.boot()
  }
  t.after(() => {
    mods?.dispose()
    hub.dispose()
    fake.dispose()
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k]
      else process.env[k] = old[k]
    }
    rmSync(root, { recursive: true, force: true })
  })
  await boot()
  const chat = { kind: 'private', chatId: 'private:10000001', userId: '10000001' }
  const where = { chat, level: 'full', sessionId: 'sim' }
  const run = async () => {
    await hub.pushToSession(chat, [{ type: 'text', text: fishAtOwner ? '来我这边钓鱼' : '进房打招呼，在指定水边抛竿' }], chat.userId)
    const turn = fake.turns.at(-1)
    for (const c of turn.toolCalls) assert.equal(c.result?.ok, true, JSON.stringify(c.result))
    return turn
  }
  const first = await run()
  assert.deepEqual(first.toolCalls.map(c => c.name), ['town_enter', 'town_say', 'town_fishing'])
  assert.equal(seen[0].includes('town_observe'), false)
  assert.equal(seen[0].filter(name => ['town_fish', 'town_fishing'].includes(name)).length, 1)
  assert.equal(calls.filter(c => c.url.endsWith('/activity/fishing')).length, 1)
  assert.equal(mods.resolveTool(where, 'town_fish').name, 'town_fishing')
  fishAtOwner = true
  assert.deepEqual((await run()).toolCalls.map(c => c.name), ['town_fish_once'])
  assert.deepEqual(calls.at(-1).body, {
    kind: 'fish_once', requestId: 'near-owner', shoreMode: 'nearby', target: { memberKind: 'actor', memberId: '7' },
  })
  fishAtOwner = false
  const oldTool = mods.resolveTool(where, 'town_fishing')
  assert.match((await oldTool.execute({})).message, /合法钓点/)
  setConfig(mergeFromPanel(config, { ext: { 'town-mcp': mcp } }))
  assert.ok(mods.resolveTool(where, 'town_enter'))
  const panel = publicConfig(config)
  assert.equal(panel.ext['town-mcp'].credential, '')
  assert.equal(panel.ext['town-fish'].credentialSet, true)
  panel.ext['town-fish'].route = 'mcp'
  setConfig(mergeFromPanel(config, panel))
  assert.equal((await oldTool.execute({ x: 4, y: 5 })).ok, false)
  const afterSwitch = await run()
  assert.equal(first.sessionId, afterSwitch.sessionId)
  assert.deepEqual(afterSwitch.toolCalls.map(c => c.name), ['town_observe'])
  assert.equal(seen.at(-1).includes('town_enter'), false)
  assert.match(afterSwitch.toolCalls[0].result.message, /actor#7/)
  await mods.reload('town-mcp')
  assert.deepEqual((await run()).toolCalls.map(c => c.name), ['town_observe'])
  mods.dispose()
  config = normalize(JSON.parse(readFileSync(configFile, 'utf8')))
  await boot()
  assert.ok(mods.resolveTool(where, 'town_observe'))
  assert.equal(mods.resolveTool(where, 'town_enter'), undefined)
  const changed = mergeFromPanel(config, { ext: { 'town-fish': { baseUrl: 'https://other.test' } } })
  assert.equal(changed.ext['town-fish'].credential, '')
  assert.equal(changed.ext['town-fish'].ownerTarget, '')
  assert.equal(changed.ext['town-mcp'].credential, mcp.credential)
  setConfig(mergeFromPanel(config, { ext: { 'town-mcp': { credential: null } } }))
  assert.deepEqual(mods.buildTools(where).map(t => t.name), ['town_claim'])
  setConfig(mergeFromPanel(config, { ext: { 'town-mcp': { baseUrl: '' }, 'town-fish': { baseUrl: '' } } }))
  assert.deepEqual(mods.buildTools(where), [])
})
