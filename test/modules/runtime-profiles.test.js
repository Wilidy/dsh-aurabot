import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { normalize, mergeFromPanel, publicConfig } from '../../src/core/config/index.ts'
import { captureTarget } from '../../src/core/bot/target-scope.ts'
import { createPluginContext } from '../../src/core/module/context/plugin-context.ts'
import { ServiceRegistry } from '../../src/core/service/registry.ts'
import { boundPersona } from '../../src/persona/bindings.ts'

const botId = 'sandbox-bot'
const target = id => ({ platform: 'sandbox', botId, type: 'group', id })
const profile = id => ({
  name: id, id, isolate: ['speaker-' + id],
  bindings: [{ platform: 'sandbox', botId, groupId: id }],
})

test('旧运行方案和账号覆盖均丢弃，分组服务只按当前作用域查找', async () => {
  const a = profile('a'), b = profile('b')
  b.bindings[0].groupId = ''
  const cfg = normalize({
    persona: { current: 'fallback', bindings: [{ platform: 'sandbox', botId, persona: 'original' }] },
    botOverrides: { voice: {
      [JSON.stringify(['sandbox', botId])]: { platform: 'sandbox', botId, config: { autoMaxChars: 71 } },
      ['@profile:a']: { platform: '@profile', botId: 'a', config: { autoChance: 0.2 } },
    } },
  })
  assert.equal(boundPersona(cfg, target('a')), 'fallback')
  const next = mergeFromPanel(cfg, { runtimeProfiles: [{ ...a, persona: 'ignored', services: { voice: 'speaker-a' }, proxy: 'http://stale.invalid' }, b] })
  assert.equal(publicConfig(next).runtimeProfiles, undefined)
  assert.equal(next.botOverrides, undefined)
  assert.equal(boundPersona(next, target('a')), 'fallback')
  assert.equal(boundPersona(next, { ...target('a'), type: 'private' }), 'fallback')
  assert.equal(boundPersona(next, { ...target('a'), botId: 'other' }), 'fallback')
  const services = new ServiceRegistry()
  services.provide('voice', { speak: () => 'default' }, 'voice')
  const branch = services.child()
  const off = branch.provide('voice', { speak: () => 'a' }, 'speaker-a')
  assert.throws(() => branch.provide('voice', {}, 'speaker-b', true), /重复注册/)
  assert.equal(branch.has('tts'), false)
  await captureTarget(target('a')).run(async () => {
    await captureTarget(target('b')).run(async () => {
      await delay(2)
      assert.equal(branch.require('voice').speak(), 'a')
    })
    assert.equal(branch.provider('voice'), 'speaker-a')
    off()
    assert.equal(branch.require('voice').speak(), 'default')
    branch.detach()
  })
  assert.equal(services.require('voice').speak(), 'default')
})

test('缓存的 HTTP 方法归属当前分组，切换会话不改变服务，服务下线后旧引用失效', async t => {
  const services = new ServiceRegistry()
  const runtimeProfiles = [profile('a'), profile('b')]
  runtimeProfiles[0].isolate.push('consumer')
  services.provide('http', { fetch: () => 'default' }, 'http')
  const branch = services.child()
  const remove = branch.provide('http', { fetch: () => 'a' }, 'network-a')
  branch.provide('tts', { speak: () => 'a' }, 'speaker-a')
  const ctx = await createPluginContext({
    id: 'consumer', instanceId: 'consumer', log: {}, settings: () => ({}), http: {},
    onDispose: fn => { t.after(fn); return fn },
  }, { services: branch, rootConfig: () => ({ runtimeProfiles }) })
  for (const name of ['profileId', 'profileScope', 'withProfile', 'storageScopes', 'updateGroupConfig', 'configForBot', 'botScope', 'forBot', 'botScopes', 'disposeBotScope'])
    assert.equal(name in ctx, false, name)
  const { fetch } = ctx.http
  assert.equal(fetch(), 'a')
  await captureTarget(target('a')).run(async () => {
    const retained = ctx.http
    assert.equal(await ctx.get('tts').speak(), 'a')
    assert.equal(fetch(), 'a')
    await captureTarget(target('b')).run(async () => {
      assert.equal(fetch(), 'a')
      assert.equal(retained.fetch(), 'a')
      assert.equal(await ctx.require('tts').speak(), 'a')
    })
    assert.equal(fetch(), 'a')
    remove()
    await assert.rejects(fetch(), /不可用/)
  })
  assert.equal(ctx.http.fetch(), 'default')
  branch.detach()
})

async function proxy(t, id) {
  const server = createServer()
  const sockets = new Set()
  server.on('connect', (req, socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
    assert.equal(req.url, 'profile.invalid:80', '沙盒网关请求不能经过语音代理')
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n' + id))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close() })
  return 'http://127.0.0.1:' + server.address().port
}

test('同一沙盒适配器两个群同时触发不同人格、社区语音和本地 CONNECT 代理', async t => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-profiles-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const seen = []
  const fake = createFakeDsh({ brain: async ({ persona, text }) => {
    const id = text.includes('问题甲') ? 'a' : 'b'
    seen.push([id, persona])
    await delay(id === 'a' ? 150 : 50)
    return '<message><voice>测试语音' + (id === 'a' ? '甲' : '乙') + '</voice></message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const { savePersona } = await import('../../src/persona/personas.ts')
  prepareStorage()
  const modules = { voice: { enabled: false }, filter: { enabled: true, baseEnabled: false },
    chat: { enabled: true }, persona: { enabled: true }, http: { enabled: true } }
  const proxies = {}
  for (const id of ['a', 'b']) {
    const plugin = 'speaker-' + id
    modules[plugin] = { enabled: true }
    proxies[id] = await proxy(t, id)
    savePersona('role' + id, { name: '测试角色' + id, body: '专属人格' + id })
    const folder = join(root, 'data', 'modules', plugin)
    mkdirSync(folder, { recursive: true })
    const file = join(root, id + '.wav')
    const bytes = buildWav(new Int16Array(1600).fill(id.charCodeAt(0)), 16000)
    writeFileSync(join(folder, 'package.json'), JSON.stringify({
      name: plugin, type: 'module', main: 'index.mjs', aurabot: { api: 3, provides: ['probe'], requires: ['http'] },
    }))
    writeFileSync(join(folder, 'index.mjs'), [
      "import { appendFileSync, writeFileSync } from 'node:fs'",
      "export const inject = ['http']",
      'export function apply(ctx) {',
      'const http = ctx.http',
      "ctx.provide('probe', { name: ctx.instanceId })",
      "const probe = ctx.lazy('probe')",
      "ctx.renderer.register('voice', async (attrs, children, session) => {",
      'const text = children[0].attrs.content',
      "if (probe.name !== ctx.instanceId || 'speaker-' + session.target.id !== ctx.instanceId) throw Error('插件作用域错误')",
      "const response = await http.fetch('http://profile.invalid/test', { signal: AbortSignal.timeout(3000) }).catch(e => {throw e.cause ?? e})",
      'const route = await response.text()',
      'appendFileSync(' + JSON.stringify(join(root, 'routes')) + ', JSON.stringify([ctx.instanceId, text, route]) + "\\n")',
      'writeFileSync(' + JSON.stringify(file) + ', Buffer.from(' + JSON.stringify(bytes.toString('base64')) + ', "base64"))',
      'return { type: "voice", attrs: { url: "base64://" + ' + JSON.stringify(bytes.toString('base64')) + ' } }',
      '})',
      '}',
    ].join('\n'))
  }
  const instances = config => ['a', 'b'].map(id => ({ id, enabled: true, detached: true, config: config(id) }))
  writeSettings({
    enabled: true, modules, voice: { enabled: false },
    ext: {
      chat: { instances: instances(() => ({})).slice(1) },
      persona: { instances: instances(id => ({ personaId: 'role' + id })) },
      filter: { instances: instances(() => ({ rule: { field: 'platform', op: 'eq', value: 'sandbox' } })) },
      http: { instances: instances(id => ({ mode: 'proxy', proxy: proxies[id], githubProxy: false })) },
    },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: ['a', 'b'].map(id => ({ platform: 'sandbox', id })) },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    chat: { maxInputWaitSec: 1 },
  }, {})
  const move = change => canvasTree(change, canvasTree().revision)
  for (const label of ['a', 'b']) {
    const tree = move({ type: 'add', parentId: canvasTree().rootId, label })
    const groupId = tree.groups.find(g => g.label === label).id
    for (const row of tree.instances) {
      if (row.instance === label || row.moduleId === 'speaker-' + label ||
          (row.moduleId === 'chat' && !row.instance && label === 'a'))
        move({ type: 'move', id: row.id, groupId })
    }
  }
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  let state
  for (let i = 0; i < 130; i++) {
    state = await (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(75)
  }
  assert.equal(state.botId, botId)
  const adapterId = canvasTree().instances.find(row => row.moduleId === 'adapter-sandbox').id
  const account = app.bots.list().find(b => b.platform === 'sandbox')
  const cfg = app.getConfig()
  app.setConfig({ ...cfg, ext: { ...cfg.ext, filter: { instances: instances(channelId => ({
    rule: { field: 'channel', op: 'eq', value: { adapterId, platform: account.platform,
      selfId: account.selfId, type: 'group', channelId } },
  })) } } })
  const debug = () => JSON.stringify(fake.logs.slice(-15))
  for (const key of ['chat', 'chat@b', 'speaker-a', 'speaker-b', 'filter@a', 'filter@b', 'http@a', 'http@b'])
    assert.ok(app.modules.running(key), key + debug())
  const { self } = await (await fetch(state.url + '/_sandbox/state')).json()
  await Promise.all(['a', 'b'].map(async channelId => {
    const response = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId, userId: '10001', userName: '小林',
        text: '@' + self.name + ' 问题' + (channelId === 'a' ? '甲' : '乙') }),
    })
    assert.ok(response.ok)
  }))
  const path = join(root, 'routes')
  const rows = () => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : []
  for (let i = 0; i < 180 && !fake.logs.some(l => l.includes("渲染 voice 失败")) && rows().length < 2; i++) await delay(75)
  let sent = []
  for (let i = 0; i < 50 && !fake.logs.some(l => l.includes("渲染 voice 失败")) && sent.length < 2; i++) {
    await delay(75)
    sent = (await (await fetch(state.url + '/_sandbox/state')).json()).messages.filter(m => m.direction === 'out')
  }
  assert.ok(!fake.logs.some(line => line.includes('模块「语音」已启动')))
  t.diagnostic(JSON.stringify({ seen, routes: rows(), sent: sent.map(m => [m.channelId, m.content.slice(0, 100)]) }))
  assert.equal(sent.length, 2, debug())
  for (const msg of sent) {
    const path = msg.content.match(/\/_sandbox\/assets\/[\w-]+/)?.[0]
    assert.ok(path)
    const audio = Buffer.from(await (await fetch(state.url + path)).arrayBuffer())
    assert.deepEqual(audio, readFileSync(join(root, msg.channelId + '.wav')))
  }
  assert.equal(seen.length, 2)
  assert.equal(new Set(fake.turns.map(t => t.sessionId)).size, 2)
  for (const [id, text] of seen) {
    assert.ok(text.includes('专属人格' + id))
    assert.ok(!text.includes('专属人格' + (id === 'a' ? 'b' : 'a')))
  }
  assert.deepEqual(rows().sort(), [['speaker-a', '测试语音甲', 'a'], ['speaker-b', '测试语音乙', 'b']])
  const panel = await (await fake.call('/panel/state')).json()
  assert.ok(!panel.modules.some(m => m.id === 'group-roles'))
  assert.equal(panel.config.runtimeProfiles, undefined)
  assert.equal(panel.config.botOverrides, undefined)
  assert.ok(!('profileServices' in panel))
  const original = fake.turns.find(turn => turn.userText.includes('问题甲')).sessionId
  async function switchAndSend(text, plugin, patch) {
    const settings = app.getConfig().ext[plugin]
    const updated = settings.instances.map(row => row.id === 'a'
      ? { ...row, config: { ...row.config, ...patch } } : row)
    const saved = await (await fake.call('/save', { ext: { [plugin]: { ...settings, instances: updated } } })).json()
    assert.ok(saved.ok, saved.message)
    const reply = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'a', userId: '10001', userName: '小林', text: '@' + self.name + ' ' + text }),
    })
    assert.ok(reply.ok)
    for (let i = 0; i < 160 && !fake.turns.some(turn => turn.userText.includes(text)); i++) await delay(75)
    return fake.turns.find(turn => turn.userText.includes(text)).sessionId
  }
  assert.equal(await switchAndSend('问题甲切换代理', 'http', { proxy: proxies.b }), original)
  for (let i = 0; i < 50 && rows().length < 3; i++) await delay(75)
  assert.deepEqual(rows()[2], ['speaker-a', '测试语音甲', 'b'], JSON.stringify(fake.logs.slice(-20)))
  const switched = await switchAndSend('改用另一个角色', 'persona', { personaId: 'roleb' })
  assert.notEqual(switched, original)
  assert.notEqual(switched, fake.turns.find(turn => turn.userText.includes('问题乙')).sessionId)
  assert.ok(seen.at(-1)[1].includes('专属人格b'))
  for (let i = 0; i < 50 && rows().length < 4; i++) await delay(75)
  assert.deepEqual(rows()[3], ['speaker-a', '测试语音乙', 'b'])
})
