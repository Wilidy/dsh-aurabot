import { createWuduAdapter, wuduAccount } from '../src/adapters/wudu/index.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createPrivateBridge, discoverPrivateBridge, probePrivateBridge } from '../src/adapters/wudu/private-bridge.js'
import { createBridgeInbox } from '../src/adapters/wudu/bridge-inbox.js'

const ticket = () => 'wpb_' + randomBytes(32).toString('base64url')
const inboxError = code => e => e.code === code
const origin = 'https://town.test/alpha'
const baseUrl = origin + '/v1/'
const binding = {
  baseUrl, serverId: randomUUID(), bindingId: randomUUID(), generation: 1,
  actorId: 51, peerActorId: 72, ownerPersonId: randomUUID(), ownerRevision: randomUUID(),
}

async function until(check) {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() >= deadline) assert.fail('等待状态超时')
    await sleep(10)
  }
}

// 用超过 JS 安全整数范围的序号，消息主键反向分配，确保不依赖 messageId 的提交先后。
function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wudu-private-'))
  const bridges = []
  t.after(() => {
    for (const b of bridges) b.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const calls = [], sockets = [], messages = [], received = []
  const start = 9007199254740992n
  const seq = n => String(start + BigInt(n))
  const f = {
    dataDir, calls, sockets, messages, received, seq, token: ticket(), time: 8000, current: true,
    status: { serverId: binding.serverId, bindingId: binding.bindingId, generation: 1, actorId: 51, peerActorId: 72 },
  }
  const status = () => ({ ...f.status, headSeq: seq(messages.length) })
  function append(content, own = false) {
    const message = {
      channel: 'friend', messageId: 5000 - messages.length, conversationSeq: seq(messages.length + 1),
      fromActorId: own ? 51 : 72, toActorId: own ? 72 : 51, content, ts: new Date(f.time).toISOString(),
    }
    messages.push(message)
    return message
  }
  async function fetchImpl(raw, init) {
    const url = new URL(raw)
    const path = url.pathname.split('/').at(-1)
    const body = init.body && JSON.parse(init.body)
    calls.push({ raw, path, init, body })
    const custom = await f.intercept?.({ path, body, init, url })
    if (custom) return custom
    assert.ok(raw.startsWith(baseUrl + 'private-bridge/'))
    assert.equal(init.redirect, 'manual')
    if (path === 'capability') {
      assert.equal(init.headers.authorization, undefined)
      return Response.json({ ok: true, data: { version: 1, serverId: f.status.serverId } })
    }
    assert.equal(init.headers.authorization, 'Bearer ' + f.token)
    if (path === 'status') return Response.json({ ok: true, data: status() })
    if (path === 'history') {
      const throughSeq = url.searchParams.get('throughSeq')
      assert.equal(url.searchParams.get('limit'), '50')
      const after = Number(BigInt(url.searchParams.get('afterSeq')) - start)
      const end = Math.min(after + 50, Number(BigInt(throughSeq) - start))
      return Response.json({ ok: true, data: { ...status(), throughSeq, messages: messages.slice(after, end) } })
    }
    assert.equal(path, 'send')
    const message = append(body.content, true)
    return Response.json({ ok: true, data: { ...message, ...status() } })
  }
  function createSocket(url) {
    assert.equal(url, 'wss://town.test/alpha/v1/ws')
    const socket = new EventTarget()
    sockets.push(socket)
    socket.out = []
    socket.push = frame => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
    socket.chat = data => socket.push({ type: 'Chat', actionCode: 0, data })
    socket.close = (code = 1000) => {
      if (socket.closed) return
      socket.closed = true
      socket.dispatchEvent(Object.assign(new Event('close'), { code }))
    }
    socket.send = data => {
      const frame = JSON.parse(data)
      socket.out.push(frame)
      if (frame.type === 'ping') return socket.push({ type: 'pong' })
      assert.equal(frame.type, 'auth')
      assert.equal(frame.actionCode, 1)
      assert.equal(frame.data.token, f.token)
      assert.equal(frame.data.kind, 'private-bridge')
      socket.push({ type: 'auth', actionCode: 1,
        data: { ...status(), code: 'OK', response_id: frame.data.request_id, ...f.authOverride } })
    }
    queueMicrotask(() => socket.dispatchEvent(new Event('open')))
    return socket
  }
  const make = (options = {}) => {
    const bridge = createPrivateBridge({
      dataDir, binding, token: f.token, isCurrent: () => f.current,
      fetchImpl, createSocket, now: () => f.time, retryMs: 10,
      onMessage(entry) { received.push(entry); return 'acknowledged' },
      ...options,
    })
    bridges.push(bridge)
    return bridge
  }
  async function confirm(bridge) {
    const { code } = await bridge.prepareChallenge()
    append(code)
    assert.equal((await bridge.confirmChallenge()).confirmed, true)
    return code
  }
  return Object.assign(f, { append, make, confirm, fetchImpl, statusData: status })
}

test('只在已确认的安全挂载点使用独立令牌，旧站、异站与跳转均不带凭据', async t => {
  const f = fixture(t)
  for (const url of ['http://192.168.1.1/', 'http://localhost.example/', 'https://u:p@town.test/', 'https://town.test/?x=1']) {
    await assert.rejects(discoverPrivateBridge(url, { fetchImpl: f.fetchImpl }))
  }
  const probe = { baseUrl, serverId: binding.serverId, token: f.token, fetchImpl: f.fetchImpl }
  await assert.rejects(probePrivateBridge({ ...probe, token: 'ordinary-actor-token' }), inboxError('PRIVATE_CREDENTIAL_REQUIRED'))
  assert.equal(f.calls.length, 0)
  const local = await discoverPrivateBridge('http://127.0.0.1:9001/game/v1/', {
    fetchImpl: async () => Response.json({ ok: true, data: { version: 1, serverId: binding.serverId } }),
  })
  assert.equal(local.baseUrl, 'http://127.0.0.1:9001/game')
  f.intercept = () => new Response('', { status: 404 })
  await assert.rejects(probePrivateBridge(probe), inboxError('BRIDGE_UNAVAILABLE'))
  f.intercept = () => Response.redirect('https://other.test', 307)
  await assert.rejects(probePrivateBridge(probe), inboxError('BRIDGE_REDIRECT'))
  f.intercept = null
  await assert.rejects(probePrivateBridge({ ...probe, serverId: randomUUID() }), inboxError('SERVER_CHANGED'))
  assert.ok(f.calls.every(c => !c.init.headers.authorization))
  assert.deepEqual(await probePrivateBridge(probe), f.statusData())
  f.intercept = ({ path }) => path === 'status' ? Response.redirect('https://other.test', 302) : null
  await assert.rejects(probePrivateBridge(probe), inboxError('BRIDGE_REDIRECT'))
  assert.ok(f.calls.every(c => c.raw.startsWith(baseUrl) && !c.raw.includes(f.token)))
})

test('确认只消费新挑战一次，跳过旧历史、自己的消息和所有确认码，保留同页后续来信', async t => {
  const f = fixture(t)
  const b = f.make()
  f.append('旧历史不重放')
  const previous = await b.prepareChallenge()
  f.append(previous.code)
  const challenge = await b.prepareChallenge()
  assert.match(challenge.code, /^\/wudu-bind [A-Za-z0-9_-]{24}$/)
  f.append(challenge.code, true)
  f.append(previous.code)
  assert.equal((await b.confirmChallenge()).confirmed, false)
  f.append(challenge.code)
  f.append('确认之后立刻发言')
  f.append(challenge.code)
  f.append('   /wudu-bind 过期或错误挑战')
  f.append('自己说的', true)
  const result = await b.confirmChallenge()
  assert.equal(result.seq, f.seq(5))
  await assert.rejects(b.confirmChallenge(), inboxError('CHALLENGE_REQUIRED'))
  await b.start()
  assert.deepEqual(f.received.map(r => r.message.content), ['确认之后立刻发言'])
  assert.equal(f.received[0].key, `wudu:${binding.serverId}:51:72:4995`)
  assert.deepEqual(b.state().counts, { acknowledged: 1, filtered: 3 })
  const raw = readFileSync(join(f.dataDir, 'private-bridge.sqlite'))
  for (const secret of [f.token, challenge.code, previous.code, '旧历史不重放']) assert.equal(raw.includes(secret), false)
})

test('挑战过期、错角色、错方向、非好友频道或本地授权切换均不能绑定', async t => {
  const f = fixture(t)
  const b = f.make()
  const { code } = await b.prepareChallenge()
  const m = f.append(code)
  m.fromActorId = 13
  await assert.rejects(b.confirmChallenge(), inboxError('PRIVATE_SCOPE_CHANGED'))
  m.fromActorId = 72
  m.channel = 'world'
  await assert.rejects(b.confirmChallenge(), inboxError('PRIVATE_SCOPE_CHANGED'))
  m.channel = 'friend'
  f.time += 300000
  await assert.rejects(b.confirmChallenge(), inboxError('CHALLENGE_EXPIRED'))
  assert.equal(b.state().confirmed, false)
  f.current = false
  await assert.rejects(b.prepareChallenge(), inboxError('BINDING_INACTIVE'))
})

test('直播与分页交错、重复帧、离线和静默漏帧都由固定上界按序补齐', async t => {
  const f = fixture(t)
  const b = f.make({ heartbeatMs: 50 })
  await f.confirm(b)
  for (let i = 0; i < 51; i++) f.append('P' + i)
  let live
  f.intercept = ({ path }) => {
    if (path === 'history' && !live) {
      f.append('P51')
      live = f.append('P52')
      f.sockets[0].chat(live)
      f.sockets[0].chat(live)
    }
  }
  await b.start()
  assert.deepEqual(f.received.map(r => r.message.content), Array.from({ length: 53 }, (_, i) => 'P' + i))
  f.sockets[0].close(1006)
  f.append('掉线期间')
  await until(() => f.received.length >= 54)
  assert.equal(f.received.at(-1).message.content, '掉线期间')
  f.append('最后一条漏帧')
  await until(() => f.received.length >= 55)
  assert.equal(f.received.at(-1).message.content, '最后一条漏帧')
  assert.equal(f.sockets.length, 2)
  assert.ok(f.sockets.flatMap(s => s.out).every(frame => ['auth', 'ping'].includes(frame.type)))
  f.sockets[1].close(4409)
  assert.equal(b.state().code, 'LISTENER_REPLACED')
})

test('重启后只重试确定未交付的消息，未知状态须核查后再决定，凭据轮换接续原游标', async t => {
  const f = fixture(t)
  const first = f.make({ onMessage: entry => entry.message.content === '未知' ? undefined : 'pending' })
  await f.confirm(first)
  f.append('未知')
  f.append('未接收')
  await first.start()
  assert.deepEqual(first.state().counts, { pending: 1, uncertain: 1 })
  first.stop()
  f.status.generation++
  f.token = ticket()
  const rotated = f.make({ binding: { ...binding, generation: 2 } })
  f.append('后到')
  await rotated.start()
  assert.deepEqual(f.received.map(r => r.message.content), ['未接收', '后到'])
  const [key] = rotated.state().uncertain
  assert.equal(rotated.reconcile(key, 'pending'), true)
  assert.equal(rotated.reconcile(key, 'pending'), false)
  await rotated.sync()
  assert.equal(f.received.at(-1).message.content, '未知')
  assert.deepEqual(rotated.state().counts, { acknowledged: 3 })
  first.revoke()
  assert.equal(rotated.state().confirmed, true)
  rotated.revoke()
  assert.equal(rotated.state().confirmed, false)
})

test('进程中断的派发转入 uncertain，同站不同身份、绑定或授权版本无法续读', async t => {
  const f = fixture(t)
  const b = f.make()
  await f.confirm(b)
  const lease = createBridgeInbox({ binding: b.binding, dataDir: f.dataDir })
  lease.acquire()
  const item = f.append('收到后尚未确认')
  lease.receive(lease.cursor(), [item])
  const first = lease.take()
  for (const change of [{ ownerRevision: randomUUID() }, { ownerPersonId: randomUUID() },
    { bindingId: randomUUID() }, { serverId: randomUUID() }, { peerActorId: 40 }, { actorId: 61 }]) {
    const different = f.make({ binding: { ...binding, ...change } })
    assert.equal(different.state().confirmed, false)
  }
  const second = f.make()
  await second.start()
  assert.throws(() => lease.take(), inboxError('BINDING_INACTIVE'))
  assert.equal(f.received.length, 0)
  assert.deepEqual(second.state().uncertain, [first.key])
  assert.equal(second.reconcile(first.key, 'acknowledged'), true)
  await second.sync()
  assert.equal(f.received.length, 0)
  assert.deepEqual(second.state().counts, { acknowledged: 1 })
})

test('历史缺口或页面内混入其他会话时整页拒绝且不推进，重连后按原顺序恢复', async t => {
  const f = fixture(t)
  const bridge = f.make({ retryMs: 100 })
  await f.confirm(bridge)
  const m = f.append('缺失首项')
  f.append('次项')
  f.intercept = ({ path, url }) => {
    if (path !== 'history') return
    const throughSeq = url.searchParams.get('throughSeq')
    return Response.json({ ok: true, data: { ...f.statusData(), throughSeq, messages: f.messages.slice(2) } })
  }
  await bridge.start()
  assert.equal(bridge.state().state, 'reconnecting')
  assert.equal(bridge.state().seq, f.seq(1))
  f.intercept = null
  await until(() => f.received.length === 2)
  assert.deepEqual(f.received.map(r => r.message.content), [m.content, '次项'])
  f.append('这一条也要回滚')
  f.append('不应出现的成员').toActorId = 400
  await assert.rejects(bridge.sync(), inboxError('PRIVATE_SCOPE_CHANGED'))
  assert.equal(bridge.state().seq, f.seq(3))
  assert.equal(f.received.length, 2)
})

test('监听与发送都校验身份、作用域和运行代次，不回退到普通令牌', async t => {
  const f = fixture(t)
  const first = f.make()
  await f.confirm(first)
  f.authOverride = { peerActorId: 23 }
  await assert.rejects(first.start(), inboxError('PRIVATE_SCOPE_CHANGED'))
  assert.equal(f.sockets[0].closed, true)
  f.authOverride = null
  const second = f.make()
  await second.start()
  f.sockets[1].chat({ ...f.append('本人'), fromActorId: 23 })
  assert.equal(f.sockets[1].closed, true)
  assert.equal(f.received.length, 0)
  const third = f.make()
  await third.start()
  assert.equal(f.received.length, 1)
  f.current = false
  await assert.rejects(third.send({ content: 'x', requestId: 'req' }), inboxError('BINDING_INACTIVE'))
  assert.equal(f.calls.filter(c => c.path === 'send').length, 0)
  f.current = true
  const last = f.make()
  await last.start()
  f.intercept = ({ path }) => path === 'status' ? new Response('隐私内容', { status: 403 }) : null
  await assert.rejects(last.send({ content: 'x', requestId: 'req' }), inboxError('PRIVATE_ACCESS_DENIED'))
  assert.equal(f.calls.filter(c => c.path === 'send').length, 0)
  assert.equal(last.state().state, 'blocked')
})

function adapterFixture(f) {
  const states = [], entries = []
  const saved = { binding, token: f.token }
  const adapter = createWuduAdapter({
    getBinding: () => saved, isCurrent: () => f.current,
    createBridge: options => f.make(options),
  })
  const ctx = {
    instance: 'wudu', dataDir: () => f.dataDir, state: (...state) => states.push(state),
    emit() { assert.fail('不能走无确认的旧入口') },
    emitVerified(message, options) {
      entries.push({ message, options })
      return 'acknowledged'
    },
  }
  return { adapter, ctx, states, entries, saved }
}

test('标准适配器只允许单个固定实例，通过可信投递入口使用按镇服隔离的账号和回执', async t => {
  const f = fixture(t)
  const bridge = f.make()
  await f.confirm(bridge)
  const { adapter, ctx, states, entries, saved } = adapterFixture(f)
  await assert.rejects(adapter.start({ ...ctx, instance: 'wudu#2' }))
  await assert.rejects(adapter.start({ ...ctx, emitVerified: undefined }))
  f.append('问好')
  await adapter.start(ctx)
  assert.equal(states.at(-1)[0], 'connected')
  const peer = wuduAccount(binding)
  assert.notEqual(peer, wuduAccount({ ...binding, serverId: randomUUID() }))
  assert.notEqual(peer, wuduAccount({ ...binding, bindingId: randomUUID() }))
  assert.equal(peer, wuduAccount({ ...binding, generation: 10 }))
  const account = await adapter.whoami()
  assert.equal(account.account, wuduAccount(binding, binding.actorId))
  assert.notEqual(account.account, peer)
  assert.equal(entries.length, 1)
  const { message, options } = entries[0]
  assert.equal(message.sender.account, peer)
  assert.equal(message.chat.id, peer)
  assert.equal(message.chat.kind, 'private')
  assert.equal(message.sender.role, '')
  assert.equal(message.mentionedMe, false)
  assert.equal(message.messageId, `wudu:${binding.serverId}:51:72:4999`)
  assert.deepEqual(message.parts, [{ type: 'text', text: '问好' }])
  assert.equal(options.isCurrent(), true)
  saved.binding = { ...binding, ownerRevision: randomUUID() }
  assert.equal(options.isCurrent(), false)
  await assert.rejects(adapter.whoami())
  await adapter.stop()
  assert.equal(states.at(-1)[0], 'stopped')
})

test('出站仅向已授权的私聊对象发一段文字，异步准备后再校验守卫，稳定发送键且未知结果不重发', async t => {
  const f = fixture(t)
  const bridge = f.make()
  await f.confirm(bridge)
  const { adapter, ctx } = adapterFixture(f)
  await adapter.start(ctx)
  const chat = { kind: 'private', id: wuduAccount(binding) }
  const send = { chat, parts: [{ type: 'text', text: '答'.repeat(510) + '🎣多字' }], inResponseTo: 'turn-1' }
  const guards = { replyGuard: () => true }
  const notSent = error => error.certainty === 'not-sent'
  await assert.rejects(adapter.send(send, {}), notSent)
  await assert.rejects(adapter.send(send, { proactiveGuard: () => true }), notSent)
  await assert.rejects(adapter.send(send, { ...guards, proactiveGuard: () => true }), notSent)
  await assert.rejects(adapter.send({ ...send, chat: { ...chat, id: '陌生人' } }, guards), notSent)
  await assert.rejects(adapter.send({ ...send, chat: { ...chat, kind: 'group' } }, guards), notSent)
  await assert.rejects(adapter.send({ ...send, parts: [{ type: 'image' }] }, guards), notSent)
  let allowed = true
  f.intercept = ({ path }) => { if (path === 'status') allowed = false }
  await assert.rejects(adapter.send(send, { replyGuard: () => allowed }), notSent)
  assert.equal(f.calls.filter(c => c.path === 'send').length, 0)
  f.intercept = null
  await adapter.send(send, guards)
  await adapter.send(send, guards)
  await adapter.send({ ...send, inResponseTo: 'turn-2' }, guards)
  await adapter.send({ ...send, parts: [{ type: 'text', text: '其他' }] }, guards)
  await adapter.send({ ...send, inResponseTo: undefined }, { proactiveGuard: () => true })
  const posts = f.calls.filter(c => c.path === 'send')
  assert.equal(posts.length, 5)
  assert.equal(posts[0].body.content, '答'.repeat(510) + '…')
  assert.equal(posts[0].body.requestId, posts[1].body.requestId)
  assert.equal(new Set(posts.map(c => c.body.requestId)).size, 4)
  f.intercept = ({ path }) => path === 'send' ? new Response('服务故障', { status: 502 }) : null
  await assert.rejects(adapter.send(send, guards), e => e.certainty === 'unknown')
  assert.equal(f.calls.filter(c => c.path === 'send').length, 6)
  await adapter.stop()
})
