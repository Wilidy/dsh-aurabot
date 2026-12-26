import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { createSessionStore } from '../../packages/modules/chat/store/sessions.ts'
import { roomOf, roomKey } from '../../src/core/bot/room.ts'
import { dataDir } from '../../src/core/store/index.ts'

test('同一网关的两份内置聊天独立建会话，根与子组分别合成一条和两条语音', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'canvas-chat-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = []
  const audio = buildWav(new Int16Array(3200).fill(55), 16000)
  const proxy = createServer()
  const sockets = new Set()
  proxy.on('connect', (req, socket) => {
    if (req.url !== '127.0.0.1:' + server.address().port) return socket.destroy()
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.proxied = true
    server.emit('connection', socket)
  })
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    calls.push([url.pathname, url.searchParams.get('text'), !!req.socket.proxied])
    res.writeHead(200, { 'Content-Type': 'audio/wav' })
    res.end(audio)
  })
  let n = 0
  const pending = Promise.withResolvers()
  let waiting = false
  const fake = createFakeDsh({ brain: async ({ text }) => {
    if (!waiting && text.includes('移动中测试') && !text.includes('【当前本机时间】')) {
      waiting = true
      return pending.promise
    }
    return '<message><voice>测试语音第' + (++n) + '条</voice></message>'
  } })
  t.after(() => {
    pending.resolve('/')
    fake.dispose()
    proxy.close()
    for (const socket of sockets) socket.destroy()
    server.close()
    server.closeAllConnections()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const voice = name => ({
    enabled: true, engine: 'http', autoChance: 0,
    http: { urlTemplate: 'http://127.0.0.1:' + server.address().port + '/' + name + '?text={text}', fallback: 'text' },
  })
  const secondary = config => ({ instances: [{ id: 'game', enabled: true, detached: true, config }] })
  prepareStorage()
  writeSettings({
    enabled: true, modules: { http: { enabled: true }, voice: { enabled: true }, chat: { enabled: true } },
    voice: voice('snow'),
    ext: { http: secondary({ mode: 'proxy', proxy: 'http://127.0.0.1:' + proxy.address().port }),
      voice: secondary(voice('ming')), chat: { timeContext: true, ...secondary({ timeContext: false }) } },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'room' }] },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    chat: { maxInputWaitSec: 1 },
  }, {})
  const tree = canvasTree({ type: 'add', label: '游戏', parentId: canvasTree().rootId }, canvasTree().revision)
  const groupId = tree.groups.find(g => g.label === '游戏').id
  const instance = name => tree.instances.find(row => row.moduleId === name && row.instance === 'game')
  canvasTree({ type: 'move', id: instance('http').id, groupId }, tree.revision)
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const debug = () => JSON.stringify({ calls, n, logs: fake.logs.slice(-14) })
  let state
  for (let i = 0; i < 150; i++) {
    state = await (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(75)
  }
  assert.ok(state.connected, debug())
  const view = async () => (await fetch(state.url + '/_sandbox/state')).json()
  const mention = '@' + (await view()).self.name + ' '
  const change = edit => app.modules.changeGroup(edit, canvasTree().revision)
  for (const name of ['voice', 'chat']) {
    assert.ok(app.modules.running(name + '@game'), debug())
    await change({ type: 'move', id: instance(name).id, groupId })
    assert.ok(app.modules.running(name + '@game'), debug())
  }
  for (const [path, name] of [['/voice/test', '/snow'], ['/ext/voice/i/game/voice/test', '/ming']]) {
    const preview = await (await fake.call(path, { text: '独立试听' })).json()
    assert.equal(preview.ok, true, JSON.stringify(preview))
    assert.deepEqual(calls.splice(0).map(row => row[0]), [name])
  }
  assert.equal(n, 0, '试听不能唤醒主模型')
  const send = async (text, count) => {
    const res = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'room', userId: '10001', userName: '小林', text: mention + text }),
    })
    assert.ok(res.ok, debug())
    const outgoing = async () => (await view()).messages.filter(m => m.direction === 'out')
    for (let i = 0; i < 200 && (await outgoing()).length < count; i++) await delay(100)
    const replies = await outgoing()
    assert.equal(replies.length, count, debug())
    assert.ok(replies.every(m => m.content.includes('/_sandbox/assets/')), debug())
  }
  await send('第一次测试', 3)
  assert.equal(n, 2, debug())
  assert.deepEqual(calls.map(row => row[0]).sort(), ['/ming', '/snow', '/snow'])
  assert.deepEqual(calls.map(([path, , proxied]) => [path, proxied]).sort(),
    [['/ming', true], ['/snow', false], ['/snow', false]], debug())
  assert.equal(new Set(calls.map(row => row[1])).size, 2)
  const session = file => Object.values(JSON.parse(readFileSync(file, 'utf8')).chats)[0].sessionId
  const a = session(dataDir('sessions.json'))
  const b = session(dataDir('modules-data', 'chat', 'instances', 'game', 'sessions.json'))
  assert.notEqual(a, b)
  assert.equal(Object.values(app.hub.sessions())[0].sessionId, a)
  assert.ok(app.hub.chatOfSession(a))
  assert.equal(app.hub.chatOfSession(b), app.hub.chatOfSession(a))
  const turns = () => fake.turns.filter(row => [a, b].includes(row.sessionId))
  assert.match(turns().find(row => row.sessionId === a).userText, /【当前本机时间】/)
  assert.doesNotMatch(turns().find(row => row.sessionId === b).userText, /【当前本机时间】/)
  assert.deepEqual(turns().map(row => row.sessionId).sort(), [a, b].sort())
  await change({ type: 'update', id: groupId, enabled: false })
  assert.equal(app.hub.chatOfSession(b), '')
  await send('只给根组', 4)
  assert.equal(turns().at(-1).sessionId, a)
  await change({ type: 'update', id: groupId, enabled: true })
  await send('第三次测试', 7)
  assert.equal(n, 5, debug())
  assert.deepEqual(turns().slice(-2).map(row => row.sessionId).sort(), [a, b].sort())
  assert.equal(turns().filter(row => row.sessionId === b).some(row => row.inputText.includes('只给根组')), false)
  await send('移动中测试', 8)
  for (let i = 0; i < 60 && !waiting; i++) await delay(100)
  assert.ok(waiting, debug())
  await change({ type: 'move', id: instance('chat').id, groupId: tree.rootId })
  assert.ok(app.modules.running('chat@game'), debug())
  pending.resolve('<message><voice>旧实例延迟结果</voice></message>')
  for (let i = 0; i < 60 && !turns().some(t => t.reply.includes('旧实例')); i++) await delay(50)
  assert.ok(turns().some(t => t.reply.includes('旧实例')))
  await send('移动后验证', 10)
  assert.equal(calls.length, 10)
  assert.equal(calls.some(([, text]) => text.includes('旧实例')), false)
  assert.deepEqual(calls.slice(-2).map(row => row[0]), ['/snow', '/snow'])

  const { platform, botId } = roomOf(app.hub.chatOfSession(a))
  const account = { platform, botId }
  const privateRoom = roomKey({ ...account, type: 'private', id: '10001' })
  await change({ type: 'move', id: instance('chat').id, groupId })
  await change({ type: 'update', id: groupId, enabled: false })
  const stores = ['', 'game'].map(instance => {
    const store = createSessionStore({ getConfig: app.getConfig, scope: account, instance })
    store.updateMap(map => {
      map.chats[privateRoom] = { sessionId: 'private-' + (instance || 'main') }
      return true
    })
    return store
  })
  assert.equal(app.hub.resetPersonChat('10001', account).ok, true)
  assert.equal(app.modules.running('chat@game'), null)
  assert.ok(stores[0].memoryResetAt('10001') > 0)
  assert.equal(stores[0].memoryResetAt('10001'), stores[1].memoryResetAt('10001'))
  for (const store of stores) assert.equal(store.map().chats[privateRoom], undefined)
  assert.ok(fake.ctx.workspaceRegistry.archivedSessionIds.includes('private-game'))
  assert.equal((await app.hub.resetSessions(account)).ok, true)
  assert.equal(app.modules.running('chat@game'), null)
  await change({ type: 'update', id: groupId, enabled: true })
  assert.equal(app.hub.chatOfSession(a), '')
  assert.equal(app.hub.chatOfSession(b), '')
})
