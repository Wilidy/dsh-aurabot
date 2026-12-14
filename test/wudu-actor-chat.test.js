import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { normalize } from '../src/core/config.js'
import { createModules } from '../src/core/modules.js'
import { parseCommand, runCommand } from '../src/chat/commands.js'
import { createGateway } from '../src/gateway/index.js'
import { createIdentity } from '../src/gateway/identity.js'
import { fixedSharedPrimary } from '../src/gateway/shared-private-route.js'
import { createHub } from '../src/chat/hub.js'
import { createWuduAdapter } from '../src/adapters/wudu/index.js'
import {
  createActorChatClient, wuduActorAccount, wuduNamespace, wuduRoomGroupId, wuduWorldGroupId,
} from '../src/adapters/wudu/actor-chat.js'
import { createWuduOwnerBinding } from '../src/adapters/wudu/owner-binding.js'
import chatTools from '../src/modules/chat-tools/index.js'
import townFish from '../src/modules/town-fish/index.js'
import { makeFakeAdapter } from './helpers/fake-adapter.js'

const dbg = process.env.WUDU_DEBUG === '1'
const log = {
  debug: (...a) => { if (dbg) console.error('[wudu-dbg]', ...a) },
  info: (...a) => { if (dbg) console.error('[wudu-inf]', ...a) },
  warn: (...a) => console.error('[wudu-test warn]', ...a),
  error: (...a) => console.error('[wudu-test error]', ...a),
  child() { return this },
}
const actorToken = () => randomBytes(32).toString('base64url')

async function until(check, label = '条件', timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) assert.fail(`等待超时：${label}`)
    await sleep(15)
  }
}

function makeUnifiedTownHarness({
  baseUrl = 'http://town-u1.test/v1/',
  serverId = randomUUID(),
  actorId = 2,
  actorName = '大肥鱼',
  roomId = 1,
  onActionStatus = null,
} = {}) {
  const opts = { onActionStatus }
  const base = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
  let credential = actorToken()
  let currentRoomId = roomId
  let nextMessageId = 100
  const inboxMessages = []
  const sentChats = []
  const roomActions = []
  const sockets = []
  const friends = [
    { actorId: 7, name: '主人', online: true },
    { actorId: 8, name: '好友小白', online: true },
  ]

  function createFakeSocket() {
    const handlers = new Map()
    const sock = {
      readyState: 1,
      authed: false,
      closed: false,
      addEventListener(type, fn) {
        const list = handlers.get(type) || []
        list.push(fn)
        handlers.set(type, list)
      },
      emit(type, ev = {}) {
        for (const fn of handlers.get(type) || []) fn(ev)
      },
      send(raw) {
        if (sock.closed) return
        const msg = JSON.parse(raw)
        if (msg.type === 'ping') {
          queueMicrotask(() => sock.emit('message', { data: JSON.stringify({ type: 'pong', actionCode: 0, data: { t: Date.now() } }) }))
          return
        }
        if (msg.type === 'auth' && msg.actionCode === 1) {
          const d = msg.data || {}
          if (d.kind === 'actor-chat' && d.token === credential) {
            sock.authed = true
            const maxFriendMessageId = inboxMessages.reduce((max, m) => Math.max(max, m.messageId || 0), nextMessageId)
            queueMicrotask(() => sock.emit('message', {
              data: JSON.stringify({
                type: 'auth', actionCode: 1,
                data: {
                  response_id: d.request_id, code: 'OK', msg: 'success',
                  serverId, actorId, actorName, roomId: currentRoomId, maxFriendMessageId,
                },
              }),
            }))
          } else {
            queueMicrotask(() => {
              sock.emit('message', { data: JSON.stringify({ type: 'auth', actionCode: 1, data: { response_id: d.request_id, code: 'NOT_AUTHORIZED' } }) })
              sock.close(4401, 'NOT_AUTHORIZED')
            })
          }
        }
      },
      close(code = 1000, reason = '') {
        if (sock.closed) return
        sock.closed = true
        sock.authed = false
        sock.emit('close', { code, reason })
      },
      pushChat(data) {
        if (sock.closed || !sock.authed) return
        sock.emit('message', { data: JSON.stringify({ type: 'Chat', actionCode: 0, data }) })
      },
    }
    sockets.push(sock)
    queueMicrotask(() => sock.emit('open'))
    return sock
  }

  async function handleFetch(url, init = {}) {
    const u = String(url)
    if (!u.startsWith(base + '/')) throw new Error(`未预期的地址：${u}`)
    const path = u.slice(base.length)
    const auth = init.headers?.authorization || init.headers?.Authorization || ''
    if (auth !== `Bearer ${credential}`) {
      return Response.json({ ok: false, error: 'NOT_AUTHORIZED', message: '令牌无效' }, { status: 401 })
    }
    if (path === '/v1/agent/status') {
      return Response.json({
        ok: true, actorId, actorName, serverId,
        roomId: currentRoomId, seatKind: 'action', paused: false, revokedAt: null,
      })
    }
    if (path === '/v1/social/friends') {
      return Response.json({ ok: true, friends, incomingRequests: [] })
    }
    if (path.startsWith('/v1/chat/inbox')) {
      const parsed = new URL(u)
      const afterId = Number(parsed.searchParams.get('afterId') || 0)
      const limit = Number(parsed.searchParams.get('limit') || 50)
      const slice = inboxMessages.filter((m) => m.messageId > afterId).slice(0, limit)
      const lastId = slice.length ? slice.at(-1).messageId : afterId
      return Response.json({ ok: true, data: { messages: slice, lastId } })
    }
    if (path === '/v1/chat/send') {
      const body = JSON.parse(String(init.body || '{}'))
      if (body.channel === 'room' && body.roomId != null && body.roomId !== currentRoomId) {
        return Response.json({ ok: false, error: 'NOT_IN_ROOM', message: '当前不在该房间内' }, { status: 409 })
      }
      const messageId = ++nextMessageId
      sentChats.push({ messageId, ...body })
      return Response.json({ ok: true, data: { messageId, channel: body.channel, fromName: actorName, ts: new Date().toISOString() } })
    }
    if (path === '/v1/agent/room/snapshot') {
      return Response.json({
        ok: true, roomId: currentRoomId, actorId, seatKind: 'action', actionsEnabled: true,
        garden: true, gardenAgentVersion: 1, worldAgentVersion: 1, nearbyFishingVersion: 1,
        members: [{ memberKind: 'actor', memberId: String(actorId), nickname: actorName, online: true, positionState: 'known', position: { x: 1, y: 0, z: 2 } }],
      })
    }
    if (path === '/v1/agent/actions') {
      const body = JSON.parse(String(init.body || '{}'))
      roomActions.push(body)
      return Response.json({ ok: true, data: { actionId: body.requestId || 'act-1', kind: body.kind, status: 'moving', remaining: 5 } })
    }
    if (path.startsWith('/v1/agent/actions/') && !path.endsWith('/stop')) {
      const id = path.slice('/v1/agent/actions/'.length)
      const hit = typeof opts?.onActionStatus === 'function' ? opts.onActionStatus(id) : null
      if (hit) return Response.json(hit)
      return Response.json({ ok: true, data: { actionId: id, kind: 'fish_once', status: 'completed', result: { outcome: 'caught', fish: '青鳞' } } })
    }
    if (path === '/v1/agent/world/travel') {
      const body = JSON.parse(String(init.body || '{}'))
      roomActions.push({ kind: 'world_travel', ...body })
      return Response.json({ ok: true, data: { mode: body.mode, roomId: 99, garden: body.mode !== 'return' } })
    }
    if (path.startsWith('/v1/agent/garden/inspect')) {
      return Response.json({ ok: true, data: { roomId: currentRoomId, actorId: String(actorId), inGarden: true } })
    }
    throw new Error(`未实现的测试接口：${path}`)
  }

  function pushIncoming({ channel, content, fromActorId, fromMemberKind = 'actor', fromMemberId, fromName, roomId: msgRoomId, recordInbox = false }) {
    const messageId = ++nextMessageId
    const frame = {
      messageId,
      channel,
      content,
      fromMemberKind,
      fromMemberId: fromMemberId ?? String(fromActorId ?? 'player-1'),
      fromName: fromName || (fromActorId ? `actor#${fromActorId}` : '玩家'),
      ts: Date.now(),
      ...(fromActorId ? { fromActorId } : {}),
      ...(channel === 'friend' ? { toActorId: actorId } : {}),
      ...(channel === 'room' ? { roomId: msgRoomId ?? currentRoomId } : {}),
    }
    if (channel === 'friend' && recordInbox) inboxMessages.push(frame)
    for (const sock of sockets) sock.pushChat(frame)
    return frame
  }

  return {
    baseUrl: base,
    serverId,
    ns: wuduNamespace(base, serverId),
    get actorId() { return actorId },
    get actorName() { return actorName },
    get credential() { return credential },
    set credential(v) { credential = v },
    get roomId() { return currentRoomId },
    set roomId(v) { currentRoomId = v },
    sentChats,
    roomActions,
    sockets,
    createSocket: createFakeSocket,
    handleFetch,
    pushIncoming,
    addMissedFriend({ fromActorId = 7, fromName = '主人', content }) {
      const messageId = ++nextMessageId
      const msg = {
        messageId, channel: 'friend', fromMemberKind: 'actor', fromMemberId: String(fromActorId),
        fromActorId, toActorId: actorId, fromName, content, ts: new Date().toISOString(),
      }
      inboxMessages.push(msg)
      return msg
    },
  }
}

function createSharedTestDsh(dir, { onGenerate } = {}) {
  const listeners = new Map()
  const agents = new Map()
  const turns = []
  const disposers = []
  let seqCounter = 0
  let createCount = 0
  const emit = (name, ...args) => { for (const fn of listeners.get(name) || []) fn(...args) }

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
            : '默认回复：' + (msg.content || []).map((c) => c.text || '').join('')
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
  const ctx = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => listeners.get(name).delete(fn)
    },
    get: (name) => ctx.services?.[name],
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
          const sid = `s-wudu-unified-${++createCount}`
          makeAgent(sid)
          return { sessionId: sid }
        },
        resolveAgent: async (idKey) => ({ agent: agents.get(idKey) || makeAgent(idKey) }),
        fork: async () => ({ sessionId: `s-wudu-unified-fork-${++createCount}` }),
        rename: async () => {},
      },
    },
  }
  return {
    ctx,
    turns,
    dispose() { for (const d of disposers.splice(0).reverse()) { try { d() } catch {} } },
  }
}

function createUnifiedHarness(t, { onGenerate } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-wudu-unified-'))
  const wuduDataDir = join(dir, 'gateway', 'gateway', 'instances', 'wudu')
  const envKeys = ['DSH_HOME', 'AURABOT_DATA_DIR', 'AURABOT_WORKSPACE']
  const oldEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  for (const k of envKeys) process.env[k] = join(dir, k)

  const ownerRevision = '11111111-2222-4333-8444-555555555555'
  const identity = createIdentity({ dataDir: join(dir, 'identity'), log })
  const ownerId = identity.claimOwner('qq', '10001')

  let config = normalize({
    setupDone: true,
    enabled: true,
    dryRun: false,
    ownerQQ: '10001',
    botQQ: '20002',
    ownerPersonId: ownerId,
    ownerAuthorization: { owner: ownerId, revision: ownerRevision },
    multiPlatformPrivateSession: true,
    ownerPrimary: { mode: 'fixed', platform: 'qq', instance: 'qq', account: '10001' },
    platforms: { qq: { enabled: true } },
    voice: { enabled: false },
    stickers: { enabled: false, autoChance: 0 },
    workspaceDir: process.env.AURABOT_WORKSPACE,
    merge: { enabled: false },
    group: {
      quietHours: [0, 0],
      cooldownSec: 0,
      maxPerHour: 100,
      mustMaxPerHour: 0,
      overrides: {},
    },
    ext: { 'town-fish': { enabled: true, baseUrl: '', credential: '', seatKind: 'action' } },
  })
  const getConfig = () => config
  const setConfig = (next) => { config = normalize(next) }

  let activeTown = null
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(activeTown, `缺少 activeTown 处理请求：${url}`)
    return activeTown.handleFetch(url, init)
  })

  const dsh = createSharedTestDsh(dir, { onGenerate })

  const qq = makeFakeAdapter({ id: 'qq', name: 'QQ', self: { account: '20002', name: 'QQ' } })
  let hub
  let mods
  let wuduBinding
  const gateway = createGateway({
    config: { get platforms() { return getConfig().platforms } },
    dataDir: (...parts) => join(dir, 'gateway', ...parts),
    identity,
    log,
  })
  gateway.register(() => qq)

  wuduBinding = createWuduOwnerBinding({
    getConfig,
    setConfig,
    identity,
    dataDir: wuduDataDir,
    fetchImpl: (url, init) => globalThis.fetch(url, init),
    invalidateSource: (platform, account) => hub?.invalidateSharedSource?.(platform, account),
  })

  gateway.register(() => createWuduAdapter({
    getBinding: () => wuduBinding.getChannelBinding(),
    isCurrent: (binding) => wuduBinding.isChannelCurrent(binding),
    getActorChat: () => wuduBinding.getActorChatConfig(),
    isActorChatCurrent: (scope) => wuduBinding.isActorChatCurrent(scope),
    createActorChat: (opts) => createActorChatClient({ ...opts, retryMs: 50, createSocket: () => activeTown.createSocket() }),
  }))

  const core = {
    hub: null,
    gateway,
    identity,
    getConfig,
    verifyWuduToolScope: async (originChatId) => wuduBinding.verifyActorChatToolScope(originChatId),
  }

  hub = createHub({
    dsh: dsh.ctx,
    log,
    gateway,
    identity,
    getConfig,
    setConfig,
    buildTools: (where) => mods.buildTools(where),
    toolsGeneration: () => mods.generation(),
    resolveSharedPrimary: () => fixedSharedPrimary({ cfg: getConfig(), identity, instances: gateway.instances() }),
    onCommand: async (msg, claimSensitive) => {
      const cmd = parseCommand(msg.text)
      if (!cmd) return null
      if (['bind'].includes(cmd.name) && !claimSensitive?.(cmd.name)) return ''
      return runCommand(cmd, msg, { getConfig, setConfig, identity, mutes: { set() {}, clear() {} }, hub })
    },
  })
  core.hub = hub
  hub.setGateway(gateway)
  mods = createModules({ ctx: dsh.ctx, core, logger: log, getConfig, setConfig, builtins: [townFish, chatTools], version: 'test' })

  const unsubSession = dsh.ctx.on('session/event', hub.onSessionEvent)
  const unsubMsg = gateway.onMessage((m) => hub.onGatewayMessage(m))
  const unsubRecall = gateway.onEvent((ev) => { if (ev?.type === 'recall' && ev.chatId && ev.messageId) hub.onGatewayRecall(ev.chatId, ev.messageId) })

  t.after(async () => {
    unsubSession?.()
    unsubMsg?.()
    unsubRecall?.()
    await gateway.stopAll()
    mods?.dispose()
    hub.dispose()
    dsh.dispose()
    for (const [k, v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  return {
    dir,
    cfg: getConfig,
    setConfig,
    identity,
    gateway,
    qq,
    hub,
    mods,
    core,
    wuduBinding,
    setTown(town) {
      activeTown = town
      setConfig({
        ...getConfig(),
        ext: {
          ...getConfig().ext,
          'town-fish': { enabled: true, baseUrl: town.baseUrl, credential: town.credential, seatKind: 'action' },
        },
      })
    },
  }
}

test('统一雾都接入：默认拦截未加白名单私聊/房间/全服；/bind + /bind-code 认主后进共享会话，白名单独立生效且仅主人可用 town_*', async (t) => {
  const seenTurns = []
  const h = createUnifiedHarness(t, {
    onGenerate: async ({ msg, toolNames, callTool }) => {
      const text = (msg.content || []).map((c) => c.text || '').join('')
      seenTurns.push({ text, hasTownMove: toolNames.includes('town_move') })
      if (text.includes('触发移动')) {
        if (!toolNames.includes('town_move')) return '移动结果:未挂载'
        const res = await callTool('town_move', { x: 1, y: 2 })
        return `移动结果:${res?.ok}`
      }
      if (text.includes('全服晚上好')) return '收到全服:全服晚上好'
      return `收到:${text.split('\n').pop()}`
    },
  })

  const town = makeUnifiedTownHarness({ actorId: 2, actorName: '大肥鱼', roomId: 10 })
  h.setTown(town)

  await h.mods.boot()
  await h.gateway.sync()

  const enabled = await h.wuduBinding.enableChat()
  assert.equal(enabled.ok, true)
  assert.equal(enabled.ownerBound, false)
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  // 1) 未绑定的好友私聊 / 未加白名单房间 / 未加白名单全服 一律被拦截
  town.pushIncoming({ channel: 'friend', fromActorId: 8, fromName: '好友小白', content: '未加白名单私聊' })
  town.pushIncoming({ channel: 'room', fromActorId: 8, fromName: '好友小白', content: '未加白名单房间', roomId: 10 })
  town.pushIncoming({ channel: 'world', fromActorId: 8, fromName: '好友小白', content: '未加白名单全服' })
  await sleep(120)
  assert.equal(seenTurns.length, 0, '未入白名单的私聊/房间/全服不得进模型')
  assert.equal(town.sentChats.length, 0)

  // 2) 通过 /bind + /bind-code 将游戏内主人角色 (actor#7) 绑定到主人名下
  h.qq.pushInbound({ chat: { kind: 'private', id: '10001' }, sender: { account: '10001', name: '主人' }, messageId: 'qq-bind', at: Date.now(), mentionedMe: false, parts: [{ type: 'text', text: '/bind' }] })
  await until(() => h.qq.sent.some((s) => /bind-code/i.test(s.message?.parts?.[0]?.text || '')), 'QQ 返回绑定口令')
  const codeMatch = /([0-9]{6})/.exec(h.qq.sent.at(-1).message.parts[0].text)
  assert.ok(codeMatch, '应生成 6 位绑定口令')

  town.pushIncoming({ channel: 'friend', fromActorId: 7, fromName: '主人', content: `/bind-code ${codeMatch[1]}` })
  await until(() => town.sentChats.some((s) => s.channel === 'friend' && s.targetActorId === 7 && /绑定好了/.test(s.content)), '游戏内收到绑定成功回执')
  assert.equal(h.wuduBinding.presentChat().ownerBound, true)

  // 3) 主人游戏好友私聊 → 进 multi:owner-private 共享会话，携带 town_* 并可跨端互通
  town.pushIncoming({ channel: 'friend', fromActorId: 7, fromName: '主人', content: '触发移动' })
  await until(() => town.sentChats.some((s) => s.channel === 'friend' && s.targetActorId === 7 && /移动结果:true/.test(s.content)), '主人私聊应回流移动成功')
  assert.equal(town.roomActions.length, 1, '主人私聊允许执行 town_move')

  // 4) 其他好友小白 (actor#8) 加入私聊白名单 → 进 social 独立私聊，不挂载 town_* 工具
  const whiteFriendChatId = `wudu:private:${wuduActorAccount(town.ns, 8)}`
  h.setConfig({ ...h.cfg(), allow: { ...h.cfg().allow, private: [whiteFriendChatId] } })
  const countBeforeFriend = seenTurns.length
  town.pushIncoming({ channel: 'friend', fromActorId: 8, fromName: '好友小白', content: '触发移动' })
  await until(() => town.sentChats.some((s) => s.channel === 'friend' && s.targetActorId === 8 && /移动结果:未挂载/.test(s.content)), '白名单好友回复')
  assert.equal(seenTurns[countBeforeFriend].hasTownMove, false, '非主人私聊绝不挂载 town_*')
  assert.equal(town.roomActions.length, 1, '非主人私聊不得触发动作')

  // 5) 房间聊天与全服聊天加入白名单后独立收发，房间回复携带 roomId 防串房；非主人发言调 town_* 被拦截，主人在房发言放行
  const roomGroupChatId = `wudu:group:${wuduRoomGroupId(town.ns, 10)}`
  const worldGroupChatId = `wudu:group:${wuduWorldGroupId(town.ns)}`
  h.setConfig({ ...h.cfg(), allow: { ...h.cfg().allow, groups: [roomGroupChatId, worldGroupChatId] } })

  // 5a) 非主人在白名单房间内请求移动 -> town_move 被拒 (ok=false)
  town.pushIncoming({ channel: 'room', fromActorId: 8, fromName: '好友小白', content: '@大肥鱼 触发移动', roomId: 10 })
  await until(() => town.sentChats.some((s) => s.channel === 'room' && /移动结果:false/.test(s.content)), '房间内非主人 town_move 应被拒')
  assert.equal(town.roomActions.length, 1)

  // 5b) 主人亲自在白名单房间说话请求移动 -> town_move 放行且回复带 roomId=10
  town.pushIncoming({ channel: 'room', fromActorId: 7, fromName: '主人', content: '@大肥鱼 触发移动', roomId: 10 })
  await until(() => town.sentChats.some((s) => s.channel === 'room' && s.roomId === 10 && /移动结果:true/.test(s.content)), '房间内主人说话放行 town_move')
  assert.equal(town.roomActions.length, 2)

  // 5c) 白名单全服消息
  town.pushIncoming({ channel: 'world', fromActorId: 8, fromName: '好友小白', content: '@大肥鱼 全服晚上好' })
  await until(() => town.sentChats.some((s) => s.channel === 'world' && /全服晚上好/.test(s.content)), '全服白名单正常回流')

  // 6) 拉取目录 /panel/wudu/targets 视图校验白名单标识
  const targets = await h.wuduBinding.fetchTargets()
  assert.equal(targets.ok, true)
  assert.equal(targets.world.allowed, true)
  assert.equal(targets.room.allowed, true)
  assert.equal(targets.friends.find((f) => f.actorId === 7)?.isOwner, true)
  assert.equal(targets.friends.find((f) => f.actorId === 8)?.allowed, true)
})

test('断线重连通过 /v1/chat/inbox 补收离线好友私聊，跨服切换使旧绑定失效且 send_to_platform 可发到雾都', async (t) => {
  const h = createUnifiedHarness(t, {
    onGenerate: async ({ msg, callTool }) => {
      const text = (msg.content || []).map((c) => c.text || '').join('')
      if (text.includes('给雾都发一句话')) {
        const res = await callTool('send_to_platform', { platform: '雾都', text: '大厅到雾都的传话' })
        return `传话结果:${res?.ok}`
      }
      return `已收:${text}`
    },
  })

  const townA = makeUnifiedTownHarness({ baseUrl: 'http://town-a.test/v1', actorId: 2, roomId: 5 })
  h.setTown(townA)

  await h.mods.boot()
  await h.wuduBinding.enableChat()
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'townA connected')

  // 直接绑定主人账号 (模拟已 /bind-code 绑定)
  const ownerAccA = wuduActorAccount(townA.ns, 7)
  h.identity.link('wudu', ownerAccA, h.identity.owner(), 'test')

  // 断网重连前塞入一条离线未收好友消息（早先 cursor 已锚定在初始 maxFriendMessageId）
  townA.sockets[0].close(1006, 'drop')
  townA.addMissedFriend({ fromActorId: 7, fromName: '主人', content: '离线期间发给你的私聊' })
  await until(() => townA.sentChats.some((s) => s.channel === 'friend' && /离线期间发给你的私聊/.test(s.content)), '重连后补收离线好友消息')

  // 从 QQ 主人共享私聊调用 send_to_platform 发送到「雾都」
  h.qq.pushInbound({ chat: { kind: 'private', id: '10001' }, sender: { account: '10001', name: '主人' }, messageId: 'qq-to-wudu', at: Date.now(), mentionedMe: false, parts: [{ type: 'text', text: '给雾都发一句话' }] })
  await until(() => townA.sentChats.some((s) => s.channel === 'friend' && s.targetActorId === 7 && s.content === '大厅到雾都的传话'), 'send_to_platform 送到雾都好友私聊')

  // 切换到不同地址的镇服 B：cleanup / syncStaleChat 应自动解绑旧服务器上的 wudu 主人账号并停用 wudu
  const townB = makeUnifiedTownHarness({ baseUrl: 'http://town-b.test/v1', actorId: 2, roomId: 5 })
  h.setTown(townB)
  h.wuduBinding.syncStaleChat()
  assert.equal(h.wuduBinding.presentChat().ownerBound, false, '跨服后旧服务器绑定必须自动解除')
  assert.equal(h.wuduBinding.presentChat().enabled, false)
  assert.equal(await h.wuduBinding.verifyActorChatToolScope(`wudu:private:${ownerAccA}`), false)
})

test('真实宿主回归：[缺陷#4,#5] 跨轮次 town_action_status 不误命中节流、共享会话与非主人雾都/绑定撤销门禁完整生效', async (t) => {
  const statusCalls = []
  let pollSeq = 0
  const turnLogs = []
  const h = createUnifiedHarness(t, {
    onGenerate: async ({ msg, callTool }) => {
      const text = (msg.content || []).map((c) => c.text || '').join('')
      if (text.includes('第一轮查两次')) {
        await callTool('town_fish_once', { requestId: 'host-f1' })
        const r1 = await callTool('town_action_status', {})
        const r2 = await callTool('town_action_status', { actionId: 'host-f1' })
        turnLogs.push({ turn: 1, r1, r2 })
        return `第一轮:${r1.throttled ? 'T' : 'H'}/${r2.throttled ? 'T' : 'H'}`
      }
      if (text.includes('第二轮马上查终态')) {
        const r3 = await callTool('town_action_status', {})
        turnLogs.push({ turn: 2, r3 })
        return `第二轮:${r3.throttled ? 'T' : 'H'}:${r3.message}`
      }
      if (text.includes('主人去庭院')) {
        const tr = await callTool('town_world_travel', { mode: 'open' })
        const we = await callTool('town_world_edit', { op: 'roof', roof: 'jade', requestId: 'host-w1' })
        return `庭院:${tr.ok}/${we.ok}`
      }
      return `收到:${text}`
    },
  })

  const town = makeUnifiedTownHarness({
    actorId: 2,
    actorName: '大肥鱼',
    roomId: 10,
    onActionStatus: (id) => {
      statusCalls.push(id)
      pollSeq++
      if (pollSeq === 1) {
        return { ok: true, data: { actionId: 'host-f1', kind: 'fish_once', status: 'fishing', phase: 'waiting_bite' } }
      }
      return { ok: true, data: { actionId: 'host-f1', kind: 'fish_once', status: 'completed', result: { outcome: 'caught', fish: '白玉鲢' } } }
    },
  })
  h.setTown(town)
  await h.mods.boot()
  await h.wuduBinding.enableChat()
  await h.gateway.sync()
  await until(() => h.gateway.instances().find((x) => x.instance === 'wudu')?.state === 'connected', 'wudu connected')

  // 1) 主人 QQ 发起第 1 轮（连续查两次 status -> 第 1 次真实请求，第 2 次在同轮合并节流）
  h.qq.pushInbound({ chat: { kind: 'private', id: '10001' }, sender: { account: '10001', name: '主人' }, messageId: 'm-t1', at: Date.now(), mentionedMe: false, parts: [{ type: 'text', text: '第一轮查两次' }] })
  await until(() => h.qq.sent.some((s) => /第一轮:H\/T/.test(s.message?.parts?.[0]?.text || '')), '第一轮同轮节流生效')
  assert.equal(statusCalls.length, 1)

  // 2) 1 秒以内紧接着由主人发起第 2 轮（跨轮次！）-> 绝不能吃第 1 轮节流缓存，立刻命中镇服终态
  h.qq.pushInbound({ chat: { kind: 'private', id: '10001' }, sender: { account: '10001', name: '主人' }, messageId: 'm-t2', at: Date.now(), mentionedMe: false, parts: [{ type: 'text', text: '第二轮马上查终态' }] })
  await until(() => h.qq.sent.some((s) => /第二轮:H:.*白玉鲢/.test(s.message?.parts?.[0]?.text || '')), '第二轮跨轮首查直击终态')
  assert.equal(statusCalls.length, 2)

  // 3) 绑定雾都主人账号 (actor#7) 并验证 QQ 共享会话与雾都私聊都可调高权工具，随后房间内陌生人被阻断
  const ownerAcc = wuduActorAccount(town.ns, 7)
  h.identity.link('wudu', ownerAcc, h.identity.owner(), 'test')
  h.qq.pushInbound({ chat: { kind: 'private', id: '10001' }, sender: { account: '10001', name: '主人' }, messageId: 'm-t3', at: Date.now(), mentionedMe: false, parts: [{ type: 'text', text: '主人去庭院' }] })
  await until(() => h.qq.sent.some((s) => /庭院:true\/true/.test(s.message?.parts?.[0]?.text || '')), 'QQ 主人共享会话可执行庭院/世界工具')

  const roomGroupChatId = `wudu:group:${wuduRoomGroupId(town.ns, 10)}`
  h.setConfig({ ...h.cfg(), allow: { ...h.cfg().allow, groups: [roomGroupChatId] } })
  town.pushIncoming({ channel: 'room', fromActorId: 8, fromName: '好友小白', content: '@大肥鱼 主人去庭院', roomId: 10 })
  await until(() => town.sentChats.some((s) => s.channel === 'room' && /庭院:false\/false/.test(s.content)), '非主人房间发言拦截高权工具')

  // 原先绑定为主人的 actor#7 在房间里说话可操作庭院；撤销绑定后同一角色再说话立刻失去高权工具许可
  town.pushIncoming({ channel: 'room', fromActorId: 7, fromName: '主人', content: '@大肥鱼 主人去庭院', roomId: 10 })
  await until(() => town.sentChats.some((s) => s.channel === 'room' && /庭院:true\/true/.test(s.content)), '绑定期间雾都主人房间发言放行')

  h.identity.unlink('wudu', ownerAcc)
  const sentBeforeRevoke = town.sentChats.length
  town.pushIncoming({ channel: 'room', fromActorId: 7, fromName: '主人', content: '@大肥鱼 主人去庭院', roomId: 10 })
  await until(() => town.sentChats.slice(sentBeforeRevoke).some((s) => s.channel === 'room' && /庭院:false\/false/.test(s.content)), '撤销绑定后立即阻断高权工具')
})
