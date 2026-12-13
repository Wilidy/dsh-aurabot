import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseChatId } from '../../gateway/address.js'
import { makeSendError } from '../../gateway/errors.js'
import { createTitleCaseWebSocket } from '../../core/ws-client.js'
import { townBase } from '../../modules/town-fish/connection.js'

const platform = 'wudu'

export class ActorChatError extends Error {
  constructor(code, message = code) {
    super(message)
    this.code = code
  }
}

export function wuduNamespace(baseUrl, serverId) {
  const base = townBase(String(baseUrl || ''))
  const sid = String(serverId || '').trim()
  if (!base || !sid) return ''
  return createHash('sha256').update(JSON.stringify([base, sid])).digest('hex').slice(0, 12)
}

export const wuduActorAccount = (ns, actorId) => `${ns}-actor-${actorId}`
export const wuduPlayerAccount = (ns, memberId) => `${ns}-player-${String(memberId || '').slice(0, 24)}`
export const wuduRoomGroupId = (ns, roomId) => `${ns}-room-${roomId}`
export const wuduWorldGroupId = (ns) => `${ns}-world`

export function extractWuduNamespace(chatId) {
  const parsed = parseChatId(String(chatId || ''))
  if (!parsed || parsed.platform !== platform) return ''
  const m = /^([0-9a-f]{12})-(?:actor-|room-|world$|player-)/.exec(String(parsed.id || ''))
  return m ? m[1] : ''
}

export function parseWuduChatTarget(ns, kind, id) {
  const prefix = String(ns || '').trim()
  const rawId = String(id || '').trim()
  if (!prefix || !rawId) return null
  if (kind === 'private') {
    const m = /^([0-9a-f]{12})-actor-([1-9]\d*)$/.exec(rawId)
    if (!m || m[1] !== prefix) return null
    return { channel: 'friend', targetActorId: Number(m[2]) }
  }
  if (kind === 'group') {
    if (rawId === wuduWorldGroupId(prefix)) return { channel: 'world' }
    const m = /^([0-9a-f]{12})-room-([1-9]\d*)$/.exec(rawId)
    if (!m || m[1] !== prefix) return null
    return { channel: 'room', roomId: Number(m[2]) }
  }
  return null
}

function wsEndpoint(baseUrl) {
  const url = new URL(baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = url.pathname.replace(/\/+$/, '') + '/v1/ws'
  return url.toString()
}

function toTimeoutSignal(signal, ms) {
  const t = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, t]) : t
}

async function httpJson(baseUrl, path, { credential, method = 'GET', body, signal, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const base = townBase(baseUrl)
  if (!base) throw new ActorChatError('INVALID_BASE_URL', '镇服地址须为有效的 HTTP 或 HTTPS 地址')
  const token = String(credential || '').trim()
  if (!token) throw new ActorChatError('CREDENTIALS_REQUIRED', '缺少角色令牌')

  const headers = { accept: 'application/json', authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'

  let res
  try {
    res = await fetchImpl(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      cache: 'no-store',
      signal: toTimeoutSignal(signal, timeoutMs),
    })
  } catch (err) {
    if (err instanceof ActorChatError) throw err
    throw new ActorChatError('NETWORK_ERROR', '连不上镇服，请检查地址与网络')
  }

  if (res.redirected || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {})
    throw new ActorChatError('REDIRECT', '镇服地址发生跳转，请直接填写跳转后的镇服地址')
  }

  let data = null
  try {
    data = await res.json()
  } catch {
    throw new ActorChatError(res.status >= 500 ? 'OFFLINE' : 'INVALID_RESPONSE', `镇服返回了非 JSON 响应（HTTP ${res.status}）`)
  }

  if (res.status === 401 || res.status === 403 || data?.error === 'NOT_AUTHORIZED' || data?.error === 'MUTED') {
    throw new ActorChatError('ACCESS_DENIED', String(data?.message || '角色令牌无效、已轮换或角色不可用'))
  }
  if (!res.ok || data?.ok === false) {
    const code = String(data?.error || data?.code || (res.status >= 500 || res.status === 408 ? 'OFFLINE' : 'REJECTED'))
    throw new ActorChatError(code, String(data?.message || `HTTP ${res.status}`), )
  }
  return { base, data }
}

export async function fetchActorStatus({ baseUrl, credential, signal, fetchImpl = globalThis.fetch }) {
  const { base, data } = await httpJson(baseUrl, '/v1/agent/status', { credential, signal, fetchImpl })
  const payload = data.data && typeof data.data === 'object' ? data.data : data
  const serverId = String(payload?.serverId || '').trim()
  const actorId = Number(payload?.actorId)
  if (!serverId || !Number.isInteger(actorId) || actorId <= 0) {
    throw new ActorChatError('UNSUPPORTED_SERVER', '当前镇服暂不支持统一角色聊天接入（缺少 serverId 或 actorId）')
  }
  if (payload?.paused || payload?.revokedAt) {
    throw new ActorChatError('ACCESS_DENIED', '该角色已暂停或已注销')
  }
  const ns = wuduNamespace(base, serverId)
  const roomId = Number.isInteger(payload?.roomId) && payload.roomId > 0 ? payload.roomId : null
  return {
    baseUrl: base,
    serverId,
    ns,
    actorId,
    actorName: String(payload?.actorName || '').trim() || `actor#${actorId}`,
    roomId,
  }
}

export async function fetchActorDirectory({ baseUrl, credential, signal, fetchImpl = globalThis.fetch }) {
  const status = await fetchActorStatus({ baseUrl, credential, signal, fetchImpl })
  let friendsRaw = []
  try {
    const { data } = await httpJson(status.baseUrl, '/v1/social/friends', { credential, signal, fetchImpl, timeoutMs: 8000 })
    const list = Array.isArray(data?.friends) ? data.friends : Array.isArray(data?.data?.friends) ? data.data.friends : []
    friendsRaw = list
  } catch {
    friendsRaw = []
  }

  const worldId = wuduWorldGroupId(status.ns)
  const roomGroupId = status.roomId ? wuduRoomGroupId(status.ns, status.roomId) : ''
  return {
    ...status,
    world: { chatId: `${platform}:group:${worldId}`, id: worldId, kind: 'group', name: '雾都全服' },
    room: status.roomId
      ? { chatId: `${platform}:group:${roomGroupId}`, id: roomGroupId, kind: 'group', roomId: status.roomId, name: `雾都房间 #${status.roomId}` }
      : null,
    friends: friendsRaw
      .filter((f) => Number.isInteger(Number(f?.actorId)) && Number(f.actorId) > 0)
      .map((f) => {
        const fid = Number(f.actorId)
        const account = wuduActorAccount(status.ns, fid)
        return {
          actorId: fid,
          name: String(f.name || `actor#${fid}`).trim() || `actor#${fid}`,
          online: Boolean(f.online),
          account,
          chatId: `${platform}:private:${account}`,
        }
      }),
  }
}

function readCursors(file) {
  if (!file) return {}
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

function writeCursors(file, data) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(data), 'utf8')
    renameSync(tmp, file)
  } catch {
    /* 游标写盘失败不致命，Gateway 自身 dedupe 仍可拦截最近 2000 条 */
  }
}

const NON_RETRYABLE_CODES = new Set(['INVALID_BASE_URL', 'CREDENTIALS_REQUIRED', 'ACCESS_DENIED', 'UNSUPPORTED_SERVER', 'REDIRECT'])

export function createActorChatClient({
  baseUrl,
  credential,
  dataDir = '',
  isCurrent,
  onMessage,
  onState,
  fetchImpl = globalThis.fetch,
  createSocket = createTitleCaseWebSocket,
  heartbeatMs = 15000,
  authTimeoutMs = 10000,
  retryMs = 1000,
}) {
  const base = townBase(baseUrl)
  const token = String(credential || '').trim()
  const cursorFile = dataDir ? join(dataDir, 'actor-chat-cursor.json') : ''
  const abortController = new AbortController()

  let state = 'idle'
  let stateCode = ''
  let socket = null
  let cancelHandshake = null
  let heartbeat = null
  let retryTimer = null
  let failures = 0
  let scope = null
  let catchingUp = null

  function report(nextState, code = '') {
    state = nextState
    stateCode = code
    try { onState?.({ state, code, scope }) } catch { /* 状态回调异常不影响运行 */ }
  }

  function guard() {
    if (abortController.signal.aborted) throw new ActorChatError('STOPPED', '连接已停止')
    if (typeof isCurrent === 'function' && isCurrent(scope) !== true) {
      throw new ActorChatError('INACTIVE', '当前雾都接入配置已变更')
    }
  }

  function cursorKeyOf(s) {
    return s?.ns && s?.actorId ? `${s.ns}:${s.actorId}` : ''
  }

  function getCursor(s) {
    const key = cursorKeyOf(s)
    if (!key) return null
    const map = readCursors(cursorFile)
    const val = map[key]
    return Number.isSafeInteger(val) && val >= 0 ? val : null
  }

  function setCursor(s, id) {
    const key = cursorKeyOf(s)
    if (!key || !Number.isSafeInteger(id) || id < 0) return
    const map = readCursors(cursorFile)
    const prev = Number.isSafeInteger(map[key]) ? map[key] : -1
    if (id <= prev) return
    map[key] = id
    writeCursors(cursorFile, map)
  }

  function toInbound(msg, curScope) {
    const channel = msg?.channel
    const content = typeof msg?.content === 'string' ? msg.content : ''
    const messageIdNum = Number(msg?.messageId)
    if (!content || !Number.isSafeInteger(messageIdNum) || messageIdNum <= 0) return null

    const fromActorId = Number.isInteger(msg.fromActorId) && msg.fromActorId > 0 ? msg.fromActorId : null
    if (fromActorId !== null && fromActorId === curScope.actorId) return null
    if (msg.fromMemberKind === 'actor' && Number(msg.fromMemberId) === curScope.actorId) return null

    const fromName = String(msg.fromName || '').trim()
    const senderAccount = fromActorId !== null
      ? wuduActorAccount(curScope.ns, fromActorId)
      : wuduPlayerAccount(curScope.ns, msg.fromMemberId || msg.fromName || 'player')
    const senderName = fromName || (fromActorId !== null ? `actor#${fromActorId}` : '玩家')
    const atRaw = typeof msg.ts === 'number' ? msg.ts : Date.parse(msg.ts)
    const at = Number.isFinite(atRaw) ? atRaw : Date.now()

    if (channel === 'friend') {
      if (fromActorId === null) return null
      if (Number.isInteger(msg.toActorId) && msg.toActorId !== curScope.actorId) return null
      return {
        chat: { kind: 'private', id: wuduActorAccount(curScope.ns, fromActorId) },
        sender: { account: senderAccount, name: senderName, role: '' },
        messageId: `wudu-${messageIdNum}`,
        at,
        mentionedMe: false,
        parts: [{ type: 'text', text: content }],
        raw: msg,
      }
    }

    if (channel === 'room') {
      const roomId = Number(msg.roomId)
      if (!Number.isInteger(roomId) || roomId <= 0) return null
      curScope.roomId = roomId
      const mentionedMe = Boolean(curScope.actorName) && content.toLowerCase().includes(`@${curScope.actorName.toLowerCase()}`)
      return {
        chat: { kind: 'group', id: wuduRoomGroupId(curScope.ns, roomId), title: `雾都房间 #${roomId}` },
        sender: { account: senderAccount, name: senderName, role: '' },
        messageId: `wudu-${messageIdNum}`,
        at,
        mentionedMe,
        parts: [{ type: 'text', text: content }],
        raw: msg,
      }
    }

    if (channel === 'world') {
      const mentionedMe = Boolean(curScope.actorName) && content.toLowerCase().includes(`@${curScope.actorName.toLowerCase()}`)
      return {
        chat: { kind: 'group', id: wuduWorldGroupId(curScope.ns), title: '雾都全服' },
        sender: { account: senderAccount, name: senderName, role: '' },
        messageId: `wudu-${messageIdNum}`,
        at,
        mentionedMe,
        parts: [{ type: 'text', text: content }],
        raw: msg,
      }
    }

    return null
  }

  function dispatchInbound(msg, curScope) {
    const inbound = toInbound(msg, curScope)
    if (!inbound) return
    if (msg.channel === 'friend') setCursor(curScope, Number(msg.messageId))
    try { onMessage?.(inbound) } catch { /* 业务投递错误不中断 WS 监听 */ }
  }

  async function catchupFriendInbox(curScope) {
    if (catchingUp) return catchingUp
    catchingUp = (async () => {
      let after = getCursor(curScope)
      if (after === null) return
      for (let page = 0; page < 20; page++) {
        guard()
        if (state !== 'online') return
        const { data } = await httpJson(
          curScope.baseUrl,
          `/v1/chat/inbox?afterId=${after}&limit=50`,
          { credential: token, signal: abortController.signal, fetchImpl },
        )
        const payload = data?.data || {}
        const list = Array.isArray(payload.messages) ? payload.messages : []
        if (!list.length) break
        for (const item of list) {
          guard()
          if (state !== 'online') return
          dispatchInbound(item, curScope)
          const mid = Number(item?.messageId)
          if (Number.isSafeInteger(mid) && mid > after) {
            after = mid
            setCursor(curScope, mid)
          }
        }
        const nextLast = Number(payload.lastId)
        if (Number.isSafeInteger(nextLast) && nextLast > after) {
          after = nextLast
          setCursor(curScope, nextLast)
        }
        if (list.length < 50) break
      }
    })().finally(() => { catchingUp = null })
    return catchingUp
  }

  function closeSocket() {
    clearInterval(heartbeat)
    heartbeat = null
    const ws = socket
    socket = null
    cancelHandshake?.()
    try { ws?.close() } catch { /* 已断开 */ }
  }

  function stop(reason = '') {
    if (abortController.signal.aborted) return
    abortController.abort()
    clearTimeout(retryTimer)
    retryTimer = null
    closeSocket()
    report(reason ? 'blocked' : 'stopped', reason)
  }

  function scheduleReconnect(error) {
    if (abortController.signal.aborted) return
    const code = error instanceof ActorChatError ? error.code : 'OFFLINE'
    if (NON_RETRYABLE_CODES.has(code) || code === 'INACTIVE' || code === 'STOPPED') {
      stop(code === 'STOPPED' ? '' : code)
      return
    }
    if (state === 'reconnecting') return
    closeSocket()
    report('reconnecting', code)
    const delay = Math.min(60000, retryMs * (2 ** Math.min(failures++, 7)))
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect().catch(scheduleReconnect)
    }, delay)
    retryTimer.unref?.()
  }

  function authenticate(ws) {
    return new Promise((resolve, reject) => {
      let authenticated = false
      let pong = true
      const requestId = randomUUID()
      let settled = false

      function finish(err, authedScope) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        cancelHandshake = null
        if (err) reject(err)
        else resolve(authedScope)
      }

      function fail(err = new ActorChatError('OFFLINE', '连接中断')) {
        if (ws !== socket) return
        if (authenticated) scheduleReconnect(err)
        else finish(err)
      }

      cancelHandshake = () => finish(new ActorChatError('STOPPED', '连接已取消'))
      // 正在被 await 等待的握手超时禁止调用 .unref?.()，保证 Node 22 事件循环判定安全。
      const timer = setTimeout(() => fail(new ActorChatError('TIMEOUT', 'WS 鉴权超时')), authTimeoutMs)

      ws.addEventListener('error', () => fail())
      ws.addEventListener('close', (ev) => {
        if (ev?.code === 4401) fail(new ActorChatError('ACCESS_DENIED', '角色聊天凭据被拒绝'))
        else fail()
      })
      ws.addEventListener('open', () => {
        if (ws !== socket) return
        try {
          guard()
          ws.send(JSON.stringify({ type: 'auth', actionCode: 1, data: { kind: 'actor-chat', token, request_id: requestId } }))
        } catch (err) {
          fail(err)
        }
      })
      ws.addEventListener('message', (ev) => {
        if (ws !== socket) return
        try {
          guard()
          const frame = JSON.parse(String(ev.data || ''))
          const { type, actionCode, data } = frame
          if (!authenticated) {
            if (type !== 'auth' || actionCode !== 1 || data?.response_id !== requestId) return
            if (data?.code !== 'OK') {
              fail(new ActorChatError('ACCESS_DENIED', String(data?.msg || '角色聊天鉴权失败')))
              return
            }
            const ns = wuduNamespace(base, data.serverId)
            const actorId = Number(data.actorId)
            if (!ns || !Number.isInteger(actorId) || actorId <= 0) {
              fail(new ActorChatError('UNSUPPORTED_SERVER', '镇服未返回有效身份信息'))
              return
            }
            const nextScope = {
              baseUrl: base,
              serverId: String(data.serverId),
              ns,
              actorId,
              actorName: String(data.actorName || '').trim() || `actor#${actorId}`,
              roomId: Number.isInteger(data.roomId) && data.roomId > 0 ? data.roomId : null,
              maxFriendMessageId: Number.isSafeInteger(Number(data.maxFriendMessageId)) ? Number(data.maxFriendMessageId) : 0,
            }
            authenticated = true
            heartbeat = setInterval(() => {
              if (ws !== socket) return
              if (!pong) return fail(new ActorChatError('TIMEOUT', '心跳超时'))
              pong = false
              try {
                guard()
                ws.send(JSON.stringify({ type: 'ping' }))
              } catch (err) {
                fail(err)
              }
            }, heartbeatMs)
            heartbeat.unref?.()
            finish(null, nextScope)
            return
          }

          if (type === 'pong') {
            pong = true
            return
          }
          if (type === 'Chat' && actionCode === 0 && data && scope) {
            dispatchInbound(data, scope)
          }
        } catch (err) {
          fail(err)
        }
      })
    })
  }

  async function connect() {
    guard()
    report('connecting')
    const status = await fetchActorStatus({ baseUrl: base, credential: token, signal: abortController.signal, fetchImpl })
    guard()
    if (typeof isCurrent === 'function' && isCurrent(status) !== true) {
      throw new ActorChatError('INACTIVE', '接入身份或线路已变更')
    }
    const ws = socket = createSocket(wsEndpoint(base), { maxPayloadBytes: 65536 })
    const authedScope = await authenticate(ws)
    guard()
    if (socket !== ws) return
    scope = authedScope
    if (getCursor(scope) === null) {
      setCursor(scope, scope.maxFriendMessageId || 0)
    }
    failures = 0
    report('online')
    void catchupFriendInbox(scope).catch(() => {})
  }

  async function start() {
    if (state !== 'idle') return
    try {
      await connect()
    } catch (err) {
      scheduleReconnect(err)
      if (state !== 'reconnecting') throw err
    }
  }

  async function send({ chat, text }) {
    if (state !== 'online' || !scope) throw makeSendError('not-sent', 'offline', platform, '雾都连接尚未就绪')
    guard()
    const target = parseWuduChatTarget(scope.ns, chat?.kind, chat?.id)
    if (!target) throw makeSendError('not-sent', 'bad-chat', platform, '目标聊天不属于当前雾都服务器')
    const content = String(text || '').trim()
    if (!content) throw makeSendError('not-sent', 'nothing-to-send', platform)
    const body = { channel: target.channel, content }
    if (target.targetActorId) body.targetActorId = target.targetActorId
    if (target.roomId) body.roomId = target.roomId

    try {
      const { data } = await httpJson(scope.baseUrl, '/v1/chat/send', {
        credential: token,
        method: 'POST',
        body,
        signal: abortController.signal,
        fetchImpl,
        timeoutMs: 15000,
      })
      const msgData = data?.data || data
      return { messageId: String(msgData?.messageId ?? '') }
    } catch (err) {
      const code = err instanceof ActorChatError ? err.code : 'send-failed'
      const msg = err?.message || '发送失败'
      if (['ACCESS_DENIED', 'FRIEND_NOT_FOUND', 'NOT_IN_ROOM', 'CHAT_FORBIDDEN', 'CHAT_RATE_LIMITED', 'INVALID_PAYLOAD', 'MUTED', 'REDIRECT'].includes(code)) {
        throw makeSendError('not-sent', code, platform, msg)
      }
      throw makeSendError('unknown', code, platform, msg)
    }
  }

  return {
    start,
    stop: () => stop(),
    send,
    get scope() { return scope ? { ...scope } : null },
    get state() { return { state, code: stateCode, scope: scope ? { ...scope } : null } },
  }
}
