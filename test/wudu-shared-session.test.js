import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { mergeFromPanel, normalize, ownerAuthorizationRevision, publicConfig } from '../src/core/config.js'
import { createModules } from '../src/core/modules.js'
import { parseCommand, runCommand } from '../src/chat/commands.js'
import { parseChatId } from '../src/gateway/address.js'
import { createGateway } from '../src/gateway/index.js'
import { createIdentity } from '../src/gateway/identity.js'
import { fixedSharedPrimary } from '../src/gateway/shared-private-route.js'
import { createHub } from '../src/chat/hub.js'
import { createWuduAdapter, wuduAccount } from '../src/adapters/wudu/index.js'
import { createWuduOwnerBinding } from '../src/adapters/wudu/owner-binding.js'
import { createPrivateBridge, revokePrivateBridge } from '../src/adapters/wudu/private-bridge.js'
import chatTools from '../src/modules/chat-tools/index.js'
import townFish from '../src/modules/town-fish/index.js'
import { makeFakeAdapter } from './helpers/fake-adapter.js'

const log = { debug() {}, info() {}, warn() {}, error() {}, child() { return this } }
const ticket = () => 'wpb_' + randomBytes(32).toString('base64url')

async function until(check, label = '条件', timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) assert.fail(`等待超时：${label}`)
    await sleep(15)
  }
}

function makeTownHarness({ baseUrl = 'https://town-a.test/v1/', serverId = randomUUID(), bindingId = randomUUID(), actorId = 2, peerActorId = 7 } = {}) {
  const messages = []
  const sent = []
  const statusCalls = []
  const sockets = []
  const tokens = new Map()
  let generation = 1
  const currentToken = () => {
    for (const [k, v] of tokens.entries()) {
      if (v === generation) return k
    }
    return ''
  }
  const addToken = (tok, gen = generation) => { tokens.set(tok, gen) }
  const firstToken = ticket()
  addToken(firstToken, 1)

  const state = {
    baseUrl,
    serverId,
    bindingId,
    actorId,
    peerActorId,
    get generation() { return generation },
    set generation(v) { generation = v },
    messages,
    sent,
    statusCalls,
    sockets,
    firstToken,
    addToken,
    pushOwnerChat(content, extra = {}) {
      const seq = String(messages.length + 1)
      const message = {
        channel: 'friend',
        messageId: 1000 + messages.length + 1,
        conversationSeq: seq,
        fromActorId: peerActorId,
        toActorId: actorId,
        content,
        ts: new Date(1_796_000_000_000 + messages.length * 1000).toISOString(),
        ...extra,
      }
      messages.push(message)
      for (const s of sockets) {
        if (!s.closed && s.authed) {
          s.push({ type: 'Chat', actionCode: 0, data: message })
        }
      }
      return message
    },
    async fetchImpl(raw, init = {}) {
      const url = new URL(raw)
      if (!raw.startsWith(baseUrl)) throw new Error(`未预期请求地址: ${raw}`)
      const sub = raw.slice(baseUrl.length).split('?')[0]
      const body = init.body ? JSON.parse(init.body) : null
      if (sub === 'private-bridge/capability') {
        return Response.json({ ok: true, data: { version: 1, serverId: state.serverId } })
      }
      if (sub === 'agent/status') {
        statusCalls.push({ serverId: state.serverId, url: raw })
        return Response.json({ ok: true, actorId, roomId: 1, seatKind: 'action' })
      }
      if (sub === 'agent/room/snapshot') {
        observeCalls.push({ serverId: state.serverId, url: raw })
        return Response.json({
          ok: true, roomId: 1, actorId, actionsEnabled: true, nearbyFishingVersion: 1, seatKind: 'action',
          members: [{ memberKind: 'actor', memberId: String(peerActorId), nickname: '主人', online: true }],
        })
      }
      const auth = String(init.headers?.authorization || '')
      const tok = auth.startsWith('Bearer ') ? auth.slice(7) : ''
      const tokGen = tokens.get(tok)
      if (!tokGen || tokGen !== generation) {
        return new Response(JSON.stringify({ ok: false, error: 'PRIVATE_ACCESS_DENIED' }), { status: 403 })
      }
      const status = {
        serverId: state.serverId,
        bindingId,
        actorId,
        peerActorId,
        generation,
        headSeq: String(messages.length),
      }
      if (sub === 'private-bridge/status') {
        return Response.json({ ok: true, data: status })
      }
      if (sub === 'private-bridge/history') {
        const afterSeq = Number(url.searchParams.get('afterSeq') || '0')
        const throughSeq = Number(url.searchParams.get('throughSeq') || String(messages.length))
        const slice = messages.filter((m) => Number(m.conversationSeq) > afterSeq && Number(m.conversationSeq) <= throughSeq)
        return Response.json({ ok: true, data: { ...status, throughSeq: String(throughSeq), messages: slice } })
      }
      if (sub === 'private-bridge/send') {
        const seq = String(messages.length + 1)
        const existing = sent.find((x) => x.requestId === body.requestId)
        if (existing) return Response.json({ ok: true, data: { ...existing.message, ...status } })
        const message = {
          channel: 'friend',
          messageId: 1000 + messages.length + 1,
          conversationSeq: seq,
          fromActorId: actorId,
          toActorId: peerActorId,
          content: body.content,
          ts: new Date(1_796_000_000_000 + messages.length * 1000).toISOString(),
        }
        messages.push(message)
        sent.push({ content: body.content, requestId: body.requestId, generation, message })
        return Response.json({ ok: true, data: { ...message, ...status } })
      }
      throw new Error(`未预期镇服端点: ${sub}`)
    },
    createSocket() {
      const sock = new EventTarget()
      sock.closed = false
      sock.authed = false
      sockets.push(sock)
      sock.push = (frame) => sock.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
      sock.close = (code = 1000) => {
        if (sock.closed) return
        sock.closed = true
        sock.dispatchEvent(Object.assign(new Event('close'), { code }))
      }
      sock.send = (raw) => {
        const frame = JSON.parse(raw)
        if (frame.type === 'ping') return sock.push({ type: 'pong' })
        if (frame.type === 'auth') {
          const tok = frame.data?.token
          const tokGen = tokens.get(tok)
          if (!tokGen || tokGen !== generation) {
            sock.push({ type: 'error', error: { code: 'UNAUTHORIZED' } })
            sock.close(4401)
            return
          }
          sock.authed = true
          sock.push({
            type: 'auth',
            actionCode: 1,
            data: {
              serverId: state.serverId,
              bindingId,
              actorId,
              peerActorId,
              generation,
              headSeq: String(messages.length),
              code: 'OK',
              response_id: frame.data?.request_id,
            },
          })
        }
      }
      queueMicrotask(() => sock.dispatchEvent(new Event('open')))
      return sock
    },
  }
  state.currentToken = currentToken
  return state
}

function createSharedHarness(t, {
  multiPlatformPrivateSession = true,
  withOwnerPrimary = true,
  townConfig = {},
  stickersEnabled = false,
  stickers = undefined,
  customLog = log,
  useChannelBinding = false,
  onOwnerAccountLinked = undefined,
  onGenerate = null,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-wudu-shared-'))
  const oldEnv = {
    DSH_HOME: process.env.DSH_HOME,
    AURABOT_DATA_DIR: process.env.AURABOT_DATA_DIR,
    AURABOT_WORKSPACE: process.env.AURABOT_WORKSPACE,
  }
  process.env.DSH_HOME = join(dir, 'dsh')
  process.env.AURABOT_DATA_DIR = join(dir, 'data')
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')

  const ownerId = 'owner-wudu-person'
  const ownerRevision = '11111111-2222-4333-8444-555555555555'
  const identity = createIdentity({ dataDir: join(dir, 'data', 'gateway'), log })
  identity.claimOwner('qq', '10001')

  let cfg = normalize({
    setupDone: true,
    enabled: true,
    dryRun: false,
    ownerLevel: 'social',
    ownerPersonId: identity.owner(),
    ownerQQ: '10001',
    ownerAuthorization: { owner: identity.owner(), revision: ownerRevision },
    multiPlatformPrivateSession,
    ...(withOwnerPrimary ? { ownerPrimary: { mode: 'fixed', platform: 'qq', instance: 'qq', account: '10001' } } : {}),
    platforms: { qq: { enabled: true } },
    ext: {
      'town-fish': {
        enabled: true,
        baseUrl: 'https://town-a.test/v1/',
        credential: 'fish-agent-token-a',
        ownerTarget: 'actor#7',
        ...townConfig,
      },
    },
    voice: { enabled: false },
    stickers: { enabled: stickersEnabled, autoChance: 0 },
    merge: { enabled: false },
    chat: { thinkingGuard: { enabled: false } },
  })

  const getConfig = () => cfg
  const setConfig = (next) => { cfg = normalize(next) }

  const listeners = new Map()
  const emit = (name, ...args) => { for (const fn of listeners.get(name) || []) fn(...args) }
  const agents = new Map()
  const turns = []
  let seqCounter = 0
  let createCount = 0

  function makeAgent(sessionId) {
    let dshTurn = 0
    let idleChain = Promise.resolve()
    const tools = new Map()
    const contexts = new Map()
    const session = {
      id: sessionId,
      seq: 0,
      inheritedEventCount: 0,
      events: [],
      isOwnSeq: () => true,
      eventAt: (i) => session.events[i],
    }
    const agent = {
      id: sessionId,
      session,
      tools,
      inbox: { nextTurn: [], nextStep: [], remove() {} },
      cancel() {},
      ctx: {
        tools: {
          register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) },
          restrict: () => () => {},
        },
        systemPrompt: {
          context: (c) => { contexts.set(c.name, c); return () => contexts.delete(c.name) },
        },
      },
      whenIdle: () => idleChain,
      followup(msg) {
        idleChain = idleChain.then(async () => {
          dshTurn++
          const myTurn = dshTurn
          emit('agent/inbox/claimed', { agent, message: msg, turn: myTurn })
          const splicedSeq = seqCounter++
          session.seq = splicedSeq + 1
          session.events[splicedSeq] = { type: 'agent/inbox/spliced', seq: splicedSeq, data: { inserted: [{ id: msg.id }] } }
          emit('session/event', session, session.events[splicedSeq])
          for (const fn of listeners.get('agent/pre-step') || []) {
            await fn(
              { agent, messages: [msg], turn: myTurn, step: 1, signal: new AbortController().signal },
              async () => ({ kind: 'allow', messages: [msg] }),
            )
          }
          let callSeq = 0
          const callTool = async (name, args) => {
            const tool = tools.get(name)
            if (!tool) throw new Error(`工具未挂载: ${name}`)
            const callId = `call-${sessionId}-${myTurn}-${++callSeq}`
            emit('session/event', session, { type: 'tool/call', data: { turn: myTurn, callId, name } })
            return tool.execute(args, { agent, name, callId })
          }
          const reply = onGenerate
            ? await onGenerate({ agent, session, msg, myTurn, tools, callTool, toolNames: [...tools.keys()] })
            : `收到(${sessionId}#${myTurn})`
          turns.push({ sessionId, myTurn, msg, reply, toolNames: [...tools.keys()] })
          const endSeq = seqCounter++
          session.seq = endSeq + 1
          session.events[endSeq] = { type: 'turn/end', seq: endSeq, data: { turn: myTurn, reason: { kind: 'completed' } } }
          emit('session/event', session, { type: 'assistant/message', data: { turn: myTurn, message: { content: [{ type: 'text', text: String(reply ?? '') }] } } })
          emit('session/event', session, session.events[endSeq])
        })
        return idleChain
      },
    }
    agents.set(sessionId, agent)
    return agent
  }

  const wsObj = { id: 'workspace', path: dir, title: 'Aurabot · 测试', sessionIds: [], async attachSession() {} }
  const dsh = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name).delete(fn)
    },
    get: (name) => dsh.services?.[name],
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    logger: log,
    tools: { register: () => () => {} },
    systemPrompt: { variable: () => () => {} },
    webServer: { register: () => () => {} },
    agents: { get: (idKey) => agents.get(idKey) },
    sessions: { flush: async () => true },
    attachments: { admitPromptContent: async (c) => c },
    workspaceRegistry: {
      list: () => [wsObj],
      get: (idKey) => (idKey === wsObj.id ? wsObj : null),
      create: async () => wsObj,
      archiveSession: async () => {},
      archivedSessionIds: [],
      unarchiveSession: async () => {},
    },
    services: {
      sessionProjections: {},
      sessionController: {
        create: async () => {
          const sid = `s-wudu-shared-${++createCount}`
          makeAgent(sid)
          return { sessionId: sid }
        },
        resolveAgent: async (idKey) => ({ agent: agents.get(idKey) || makeAgent(idKey) }),
        fork: async () => ({ sessionId: `s-wudu-fork-${++createCount}` }),
        rename: async () => {},
      },
    },
  }
  const disposers = []

  const gateway = createGateway({ config: { get platforms() { return getConfig().platforms } }, dataDir: (...p) => join(dir, 'data', ...p), identity, log: customLog })
  const qq = makeFakeAdapter({ id: 'qq', self: { account: '20001' }, caps: { text: true, proactive: 'free' } })
  gateway.register(() => qq)

  let mods
  let hub
  let activeTown = null
  const wuduDataDir = join(dir, 'data', 'gateway', 'instances', 'wudu')
  const wuduBinding = createWuduOwnerBinding({
    getConfig,
    setConfig,
    identity,
    dataDir: wuduDataDir,
    invalidateSource: (platform, account) => hub?.invalidateSharedSource?.(platform, account),
    fetchImpl: (...args) => activeTown.fetchImpl(...args),
    bridgeFactory: (opts) => createPrivateBridge({
      ...opts,
      fetchImpl: (...args) => activeTown.fetchImpl(...args),
      createSocket: (u) => activeTown.createSocket(u),
      retryMs: 25,
    }),
  })
  gateway.register(() => createWuduAdapter({
    getBinding: () => (useChannelBinding ? wuduBinding.getChannelBinding() : wuduBinding.getBinding()),
    isCurrent: (b) => (useChannelBinding ? wuduBinding.isChannelCurrent(b) : wuduBinding.isCurrent(b)),
    createBridge: (opts) => createPrivateBridge({
      ...opts,
      fetchImpl: (...args) => activeTown.fetchImpl(...args),
      createSocket: (u) => activeTown.createSocket(u),
      retryMs: 25,
    }),
  }))

  hub = createHub({
    dsh,
    getConfig,
    setConfig,
    log: customLog,
    gateway,
    identity,
    stickers,
    onOwnerAccountLinked,
    onCommand: async (msg, claimSensitive) => {
      const cmd = parseCommand(msg.text)
      if (!cmd) return null
      if (['bind'].includes(cmd.name) && !claimSensitive?.(cmd.name)) return ''
      return runCommand(cmd, msg, { getConfig, setConfig, identity, mutes: { set() {}, clear() {} }, hub })
    },
    buildTools: (where) => mods.buildTools(where),
    toolsGeneration: () => mods.generation(),
    resolveSharedPrimary: () => fixedSharedPrimary({ cfg: getConfig(), identity, instances: gateway.instances() }),
  })
  const core = {
    hub,
    gateway,
    identity,
    verifyWuduToolScope: async (originChatId) => {
      const saved = wuduBinding.getBinding()
      if (!saved?.binding) return false
      if (originChatId) {
        const addr = parseChatId(originChatId)
        if (!addr || addr.platform !== 'wudu' || addr.id !== wuduAccount(saved.binding)) return false
      }
      return wuduBinding.verifyToolScope(saved.binding)
    },
  }
  mods = createModules({
    ctx: dsh,
    core,
    logger: log,
    getConfig,
    setConfig,
    builtins: [townFish, chatTools],
    version: 'test',
  })

  const offSession = dsh.on('session/event', hub.onSessionEvent)
  const offVerified = gateway.setVerifiedMessageHandler((m, opts) => hub.deliverVerifiedInbound(m, opts))
  const offMsg = gateway.onMessage((m) => {
    hub.onGatewayMessage(m).catch(() => {})
  })

  t.after(async () => {
    offVerified?.()
    offMsg?.()
    offSession?.()
    wuduBinding.stopPending()
    await gateway.stopAll()
    mods?.dispose()
    hub.dispose()
    for (const d of disposers.splice(0).reverse()) {
      try { d() } catch {}
    }
    for (const [k, v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  return {
    dir, wuduDataDir, cfg: getConfig, setConfig, identity, gateway, qq, hub, mods, core, wuduBinding, agents, turns,
    setTown(town) { activeTown = town },
    ownerId,
    ownerRevision,
  }
}

test('Wudu 私聊绑定、配置脱敏保护与面板防篡改生效', async (t) => {
  const town = makeTownHarness()
  const h = createSharedHarness(t)
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  assert.equal(pre.ok, true)
  assert.match(pre.code, /^\/wudu-bind /)

  town.pushOwnerChat(pre.code)
  const conf = await h.wuduBinding.confirm()
  assert.equal(conf.ok, true)
  assert.equal(conf.enabled, true)

  const saved = h.cfg().platforms.wudu
  assert.equal(saved.token, town.firstToken)
  assert.ok(saved.routePin)
  assert.equal(h.identity.lookup('wudu', wuduAccount(saved.binding)), h.identity.owner())

  const pub = publicConfig(h.cfg())
  assert.equal(pub.platforms.wudu.token, '')
  assert.equal(pub.platforms.wudu.routePin, undefined)
  assert.equal(pub.platforms.wudu.tokenSet, true)

  const tampered = mergeFromPanel(h.cfg(), {
    platforms: { wudu: { enabled: false, token: 'forged-tok', routePin: 'forged-pin', binding: { actorId: 999 } } },
  })
  assert.deepEqual(tampered.platforms.wudu, saved)

  const hUnbound = createSharedHarness(t)
  const forged = mergeFromPanel(hUnbound.cfg(), { platforms: { wudu: { enabled: true, token: 'forged' } } })
  assert.equal(forged.platforms.wudu, undefined)
})

test('QQ 与雾都好友私聊互通同一 multi:owner-private 共享会话，并在撤绑后拦截在途回复', async (t) => {
  const town = makeTownHarness()
  const replies = []
  let gateResolve = null
  const h = createSharedHarness(t, {
    onGenerate: async ({ msg }) => {
      if (/拦截回复/.test(msg.content.map((c) => c.text).join(''))) {
        await new Promise((r) => { gateResolve = r })
        return '不该发出的游戏回复'
      }
      const out = `同会话回应:${replies.length + 1}`
      replies.push(out)
      return out
    },
  })
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  town.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  // 1. 先从 QQ 发一条主人私聊进入共享会话
  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-m1',
    at: Date.now(),
    parts: [{ type: 'text', text: 'QQ第一句' }],
  })
  await until(() => h.qq.sent.length === 1, 'qq reply 1')
  const qqSid = h.turns[0].sessionId

  // 2. 再从雾都游戏私聊发一句，必须进入完全相同的 sessionId 并回发给 Wudu（带 replyGuard/inResponseTo）
  town.pushOwnerChat('游戏里第一句')
  await until(() => town.sent.length === 1, 'wudu reply 1')
  assert.equal(h.turns.length, 2)
  assert.equal(h.turns[1].sessionId, qqSid)
  assert.equal(town.sent[0].content, '同会话回应:2')

  // 3. 在途回复阶段撤销绑定，replyGuard 立即拒绝出站，不发往镇服
  town.pushOwnerChat('请拦截回复')
  await until(() => Boolean(gateResolve), 'turn waiting on gate')
  h.wuduBinding.revoke()
  revokePrivateBridge({ dataDir: h.wuduDataDir, binding: { ...town, baseUrl: town.baseUrl, ownerPersonId: h.identity.owner(), ownerRevision: h.ownerRevision } })
  await h.gateway.sync()
  gateResolve()
  await sleep(60)
  assert.equal(town.sent.length, 1)
})

test('未开启共享会话或缺失主平台时可信入站返回 pending 不落普通会话，开启后可恢复交付', async (t) => {
  const town = makeTownHarness()
  const h = createSharedHarness(t, { multiPlatformPrivateSession: false, withOwnerPrimary: false })
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  town.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  await h.gateway.sync()

  town.pushOwnerChat('共享关着时的游戏私聊')
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')
  await sleep(120)
  // 没有误落入任何会话，也不会发回复
  assert.equal(h.turns.length, 0)
  assert.equal(town.sent.length, 0)

  // 开启多端共享与固定主平台后，重新启动适配器会从未确认游标自动补收该消息
  h.setConfig({
    ...h.cfg(),
    multiPlatformPrivateSession: true,
    ownerPrimary: { mode: 'fixed', platform: 'qq', instance: 'qq', account: '10001' },
  })
  h.hub.refreshSharedConfig()
  const wuduAdapter = createWuduAdapter({
    getBinding: () => h.wuduBinding.getBinding(),
    isCurrent: (b) => h.wuduBinding.isCurrent(b),
    createBridge: (opts) => createPrivateBridge({
      ...opts,
      fetchImpl: (...args) => town.fetchImpl(...args),
      createSocket: (u) => town.createSocket(u),
      retryMs: 25,
    }),
  })
  // 通过 gateway 重连触发补收
  await h.gateway.stopAll()
  const gw2 = createGateway({ config: { get platforms() { return h.cfg().platforms } }, dataDir: (...p) => join(h.dir, 'data', ...p), identity: h.identity, log })
  gw2.register(() => makeFakeAdapter({ id: 'qq', self: { account: '20001' }, caps: { text: true, proactive: 'free' } }))
  gw2.register(() => wuduAdapter)
  h.hub.setGateway?.(gw2)
  const offVerified2 = gw2.setVerifiedMessageHandler((m, opts) => h.hub.deliverVerifiedInbound(m, opts))
  const offMsg2 = gw2.onMessage((m) => h.hub.onGatewayMessage(m).catch(() => {}))
  await gw2.sync()
  await until(() => town.sent.length === 1, 'recovered message reply')
  assert.equal(h.turns.length, 1)
  assert.match(h.turns[0].msg.content.map((c) => c.text).join(''), /共享关着时的游戏私聊/)
  offVerified2?.()
  offMsg2?.()
  await gw2.stopAll()
})

test('双镇服同数字 actorId 隔离、切回合工具重挂与切服后 town_* 作用域拦截', async (t) => {
  const townA = makeTownHarness({ baseUrl: 'https://town-a.test/v1/', actorId: 2, peerActorId: 7 })
  const townB = makeTownHarness({ baseUrl: 'https://town-a.test/v1/', actorId: 2, peerActorId: 7 })
  const toolOutcomes = []
  let activeTownRef = townA

  const h = createSharedHarness(t, {
    onGenerate: async ({ msg, callTool }) => {
      const text = msg.content.map((c) => c.text).join('')
      if (text.includes('QQ回合')) {
        toolOutcomes.push({ turn: 'qq', res: await callTool('town_status', {}) })
        return 'QQ看完房了'
      }
      if (text.includes('切服后观察')) {
        // 模拟远端同一地址 serverId 切换为镇服 B
        activeTownRef = townB
        h.setTown(townB)
      }
      toolOutcomes.push({ turn: 'wudu', res: await callTool('town_status', {}) })
      return 'Wudu处理完'
    },
  })
  h.setTown(townA)
  t.mock.method(globalThis, 'fetch', async (raw, init) => activeTownRef.fetchImpl(raw, init))

  await h.mods.boot()
  await h.gateway.sync()
  const pre = await h.wuduBinding.prepare(townA.firstToken)
  townA.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  const accA = wuduAccount(h.cfg().platforms.wudu.binding)
  const accB = wuduAccount({ ...h.cfg().platforms.wudu.binding, serverId: townB.serverId })
  assert.notEqual(accA, accB)

  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  const callsBeforeQq = townA.statusCalls.length
  // 第 1 轮从 QQ 进入，town_status 允许正常查询镇服 A
  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-scope-1',
    at: Date.now(),
    parts: [{ type: 'text', text: 'QQ回合观察' }],
  })
  await until(() => h.qq.sent.length === 1, 'qq scope turn 1')
  assert.equal(toolOutcomes[0].res.ok, true)
  assert.equal(townA.statusCalls.length, callsBeforeQq + 1)

  // 第 2 轮从 Wudu 进入：toolsKey 包含 wudu 后缀触发重新挂载新闭包，发现 serverId 变为镇服 B 后被 verifyWuduToolScope 拦截
  townA.pushOwnerChat('切服后观察')
  await until(() => toolOutcomes.length === 2, 'wudu scope turn 2')
  assert.equal(toolOutcomes[1].res.ok, false)
  assert.match(toolOutcomes[1].res.message, /接鱼线路或角色已更改/)
  assert.equal(townB.statusCalls.length, 0)
})

test('跨平台主动推送 send_to_platform 指定「雾都」可送到游戏好友私聊', async (t) => {
  const town = makeTownHarness()
  let pushResult = null
  const h = createSharedHarness(t, {
    onGenerate: async ({ callTool }) => {
      pushResult = await callTool('send_to_platform', { platform: '雾都', text: '今晚八点河边见', rich: false })
      return '已帮你通知游戏里了'
    },
  })
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  town.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-push-wudu',
    at: Date.now(),
    parts: [{ type: 'text', text: '发到雾都通知一声' }],
  })
  await until(() => h.qq.sent.length === 1, 'qq confirm reply')
  assert.equal(pushResult?.ok, true)
  assert.equal(pushResult?.platform, 'wudu')
  assert.equal(town.sent.length, 1)
  assert.equal(town.sent[0].content, '今晚八点河边见')
})

test('凭据轮换 rotate 后继续沿用原游标补收，不重复也不漏收消息', async (t) => {
  const town = makeTownHarness()
  const h = createSharedHarness(t)
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  town.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  town.pushOwnerChat('轮换前的消息')
  await until(() => town.sent.length === 1, 'reply before rotate')
  const seqBefore = town.messages.length

  const secondToken = ticket()
  town.generation = 2
  town.addToken(secondToken, 2)
  const rot = await h.wuduBinding.rotate(secondToken)
  assert.equal(rot.ok, true)
  assert.equal(h.cfg().platforms.wudu.binding.generation, 2)

  // 轮换间隙离线产生的新消息（含 1 条轮换期间产生的 owner 来信），重连 sync 后只补新消息
  town.pushOwnerChat('轮换后补收的新消息')
  await h.gateway.sync()
  await until(() => town.sent.length === 2, 'reply after rotate')
  assert.equal(h.turns.length, 2)
  assert.match(h.turns[0].msg.content.map((c) => c.text).join(''), /轮换前的消息/)
  assert.match(h.turns[1].msg.content.map((c) => c.text).join(''), /轮换后补收的新消息/)
  assert.ok(seqBefore < town.messages.length)
})

test('宿主同构目录约定：createGateway 外层拼接 gateway 后与 wuduDataDir 双层目录对齐且不报 BINDING_REQUIRED', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-wudu-hostdir-'))
  const town = makeTownHarness()
  const identity = createIdentity({ dataDir: join(dir, 'data', 'gateway'), log })
  identity.claimOwner('qq', '10001')
  const ownerRevision = '11111111-2222-4333-8444-555555555555'
  let cfg = normalize({
    setupDone: true,
    enabled: true,
    ownerPersonId: identity.owner(),
    ownerQQ: '10001',
    ownerAuthorization: { owner: identity.owner(), revision: ownerRevision },
    multiPlatformPrivateSession: true,
    ownerPrimary: { mode: 'fixed', platform: 'qq', instance: 'qq', account: '10001' },
    platforms: { qq: { enabled: true } },
    ext: {
      'town-fish': {
        enabled: true,
        baseUrl: town.baseUrl,
        credential: 'fish-agent-token-a',
        ownerTarget: 'actor#7',
      },
    },
  })
  const getConfig = () => cfg
  const setConfig = (next) => { cfg = normalize(next) }
  // 模拟 src/host.js:1722 传入 dataDir: (...p) => dataDir('gateway', ...p)，导致 gateway 内部再拼一层 gateway
  const gw = createGateway({
    config: { get platforms() { return getConfig().platforms } },
    dataDir: (...p) => join(dir, 'data', 'gateway', ...p),
    identity,
    log,
  })
  const wuduDataDir = join(dir, 'data', 'gateway', 'gateway', 'instances', 'wudu')
  const binding = createWuduOwnerBinding({
    getConfig,
    setConfig,
    identity,
    dataDir: wuduDataDir,
    fetchImpl: (...args) => town.fetchImpl(...args),
    bridgeFactory: (opts) => createPrivateBridge({
      ...opts,
      fetchImpl: (...args) => town.fetchImpl(...args),
      createSocket: (u) => town.createSocket(u),
      retryMs: 25,
    }),
  })
  gw.register(() => makeFakeAdapter({ id: 'qq', self: { account: '20001' }, caps: { text: true, proactive: 'free' } }))
  gw.register(() => createWuduAdapter({
    getBinding: () => binding.getBinding(),
    isCurrent: (b) => binding.isCurrent(b),
    createBridge: (opts) => createPrivateBridge({
      ...opts,
      fetchImpl: (...args) => town.fetchImpl(...args),
      createSocket: (u) => town.createSocket(u),
      retryMs: 25,
    }),
  }))
  t.after(async () => {
    binding.stopPending()
    await gw.stopAll()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const pre = await binding.prepare(town.firstToken)
  assert.equal(pre.ok, true)
  town.pushOwnerChat(pre.code)
  const conf = await binding.confirm()
  assert.equal(conf.ok, true)
  await gw.sync()
  await until(() => gw.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'host-like wudu connected')
  assert.equal(gw.instances().find((x) => x.instance === 'wudu')?.state, 'connected')
})

test('向仅支持纯文字的 wudu 发送含表情的多段回复时跳过不支持媒体且不打 warn 报错日志', async (t) => {
  const town = makeTownHarness()
  const infos = []
  const warns = []
  const capLog = {
    debug() {},
    info(...args) { infos.push(args.join(' ')) },
    warn(...args) { warns.push(args.join(' ')) },
    error() {},
    child() { return this },
  }
  const h = createSharedHarness(t, {
    customLog: capLog,
    stickersEnabled: true,
    stickers: {
      match: (q) => ({ name: q, md5: 'deadbeef' }),
      partFor: () => ({ type: 'sticker', media: { url: 'https://sticker.test/smile.png' } }),
      markUsed() {},
    },
    onGenerate: async () => '第一段||| <sticker:开心> |||第二段|||第三段',
  })
  h.setTown(town)
  await h.mods.boot()
  await h.gateway.sync()

  const pre = await h.wuduBinding.prepare(town.firstToken)
  town.pushOwnerChat(pre.code)
  assert.equal((await h.wuduBinding.confirm()).ok, true)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  town.pushOwnerChat('给我连着说几句带表情的话')
  await until(() => town.sent.length === 3, 'all 3 text segments delivered', 15000)
  await sleep(80)
  assert.deepEqual(town.sent.map((x) => x.content), ['第一段', '第二段', '第三段'])
  assert.equal(warns.some((w) => /共享私聊投递异常|没发出去/.test(w)), false, `不应再打 warn: ${JSON.stringify(warns)}`)
  assert.equal(infos.some((m) => /目标平台不支持该段媒体，已跳过/.test(m)), true)
  assert.equal(infos.some((m) => /已跳过 1\/4 段目标平台不支持的媒体，其余 3 段已正常送达/.test(m)), true)
})

test('雾都主人绑定统一走 /bind 与 /bind-code 流程，兼容重连与切换镇服', async (t) => {
  const townA = makeTownHarness({ baseUrl: 'https://town-a.test/v1/', actorId: 2, peerActorId: 7 })
  const townB = makeTownHarness({ baseUrl: 'https://town-a.test/v1/', actorId: 2, peerActorId: 7 })
  // 接入前就存在的历史消息：connect 锚定游标后不得回放
  townA.pushOwnerChat('接入前旧消息')

  const linkedEvents = []
  const h = createSharedHarness(t, {
    useChannelBinding: true,
    onOwnerAccountLinked: (ev) => linkedEvents.push(ev),
  })
  h.setTown(townA)
  await h.mods.boot()
  await h.gateway.sync()

  // 1. 面板点击「保存并连接」→ 连接私聊通道但尚未认主（ownerBound=false）
  const conn = await h.wuduBinding.connect(townA.firstToken)
  assert.equal(conn.ok, true)
  assert.equal(conn.connected, true)
  assert.equal(conn.ownerBound, false)
  const wuduAccA = wuduAccount(h.cfg().platforms.wudu.binding)
  const wuduChatIdA = `wudu:private:${wuduAccA}`

  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu channel connected')
  // 未认主时，工具域校验必须拒绝
  assert.equal(await h.core.verifyWuduToolScope(wuduChatIdA), false)

  // 2. 认主前在游戏发普通私聊 → 引导使用 /bind + /bind-code，不进会话、不卡队列
  townA.pushOwnerChat('未认主前试探')
  await until(() => townA.sent.length === 1, 'unbound hint sent back')
  assert.match(townA.sent[0].content, /\/bind-code/)
  assert.equal(h.turns.length, 0)

  // 3. 在 QQ 发 /bind 取 6 位口令
  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-bind-cmd',
    at: Date.now(),
    parts: [{ type: 'text', text: '/bind' }],
  })
  await until(() => h.qq.sent.length === 1, 'qq receives /bind code')
  const codeText = h.qq.sent[0].payload.parts.map((p) => p.text).join('')
  const codeMatch = /绑定口令：(\d{6})/.exec(codeText)
  assert.ok(codeMatch, `QQ 应收到 6 位绑定口令: ${codeText}`)

  // 4. 在雾都游戏内发 /bind-code 口令 完成认主
  townA.pushOwnerChat(`/bind-code ${codeMatch[1]}`)
  await until(() => townA.sent.length === 2, 'wudu receives bind success')
  assert.equal(townA.sent[1].content, '绑定好了，这个账号现在也是主人。')
  assert.equal(h.wuduBinding.present().ownerBound, true)
  assert.equal(h.identity.lookup('wudu', wuduAccA), h.identity.owner())
  assert.equal(linkedEvents.length, 1)
  assert.equal(linkedEvents[0].platform, 'wudu')
  assert.equal(linkedEvents[0].account, wuduAccA)
  assert.equal(await h.core.verifyWuduToolScope(wuduChatIdA), true)

  // 5. 认主后：QQ 与雾都互通同一 multi:owner-private 共享会话，且游戏内也能直接发 /bind
  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-after-bind',
    at: Date.now(),
    parts: [{ type: 'text', text: '绑定好了吗' }],
  })
  await until(() => h.qq.sent.length === 2, 'qq reply after bind')
  const sid = h.turns[0].sessionId

  townA.pushOwnerChat('绑定好啦来聊天')
  await until(() => townA.sent.length === 3, 'wudu reply in shared session')
  assert.equal(h.turns.length, 2)
  assert.equal(h.turns[1].sessionId, sid)
  assert.equal(townA.messages.some((m) => m.content === '接入前旧消息'), true)
  assert.equal(h.turns.some((x) => /接入前旧消息/.test(JSON.stringify(x.msg))), false)

  townA.pushOwnerChat('/bind')
  await until(() => townA.sent.length === 4, 'wudu issues new bind code via /bind')
  assert.match(townA.sent[3].content, /绑定口令：\d{6}/)
  assert.equal(h.turns.length, 2)

  // 6. 切换镇服重新 connect(townB) → 自动解绑旧 wudu 身份，重新 /bind + /bind-code 无冲突
  h.setTown(townB)
  const connB = await h.wuduBinding.connect(townB.firstToken)
  assert.equal(connB.ok, true)
  assert.equal(connB.ownerBound, false)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected to townB')
  h.qq.pushInbound({
    chat: { kind: 'private', id: '10001' },
    sender: { account: '10001', name: '主人QQ' },
    messageId: 'qq-bind-cmd-b',
    at: Date.now(),
    parts: [{ type: 'text', text: '/bind' }],
  })
  await until(() => h.qq.sent.length === 3, 'qq receives second /bind code')
  const codeB = /绑定口令：(\d{6})/.exec(h.qq.sent[2].payload.parts.map((p) => p.text).join(''))[1]
  townB.pushOwnerChat(`/bind-code ${codeB}`)
  await until(() => townB.sent.length === 1, 'townB receives bind success')
  assert.equal(townB.sent[0].content, '绑定好了，这个账号现在也是主人。')
  assert.equal(h.wuduBinding.present().ownerBound, true)
})
