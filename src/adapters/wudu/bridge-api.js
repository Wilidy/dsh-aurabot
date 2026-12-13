// 只接受私聊桥的独立凭据。所有 HTTP 和 WS 路径均从已确认的同一挂载点生成。
import { townBase } from '../../modules/town-fish/connection.js'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const id = n => Number.isSafeInteger(n) && n > 0
const positive = v => typeof v === 'string' && v === v.trim() && v.length > 0

export class BridgeError extends Error {
  constructor(code, message = code) {
    super(message)
    this.code = code
  }
}

export function requireBridge(ok, code = 'INVALID_BRIDGE_RESPONSE') {
  if (!ok) throw new BridgeError(code)
}

export function sequence(value) {
  requireBridge(typeof value === 'string' && /^(?:0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n, 'INVALID_SEQUENCE')
  return BigInt(value)
}

function address(baseUrl) {
  const base = townBase(baseUrl)
  requireBridge(base, 'INVALID_BASE_URL')
  const { protocol, hostname } = new URL(base)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  requireBridge(protocol === 'https:' || (protocol === 'http:' && local), 'HTTPS_REQUIRED')
  // 常驻进程可能继承了调试用的环境变量。即便是测试地址也不允许跳过 HTTPS 验证。
  requireBridge(protocol !== 'https:' || process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'TLS_REQUIRED')
  return base
}

function scope(data, binding) {
  requireBridge(uuid.test(data?.serverId) && uuid.test(data?.bindingId) &&
    id(data.actorId) && id(data.peerActorId) && data.peerActorId !== data.actorId && id(data.generation))
  const { serverId, bindingId, actorId, peerActorId, generation } = data
  const result = { serverId, bindingId, actorId, peerActorId, generation }
  if (binding) {
    requireBridge(Object.keys(result).every(k => result[k] === binding[k]), 'PRIVATE_SCOPE_CHANGED')
  }
  return result
}

export function freezeBinding(binding) {
  const result = scope(binding)
  const { ownerPersonId, ownerRevision } = binding
  requireBridge(positive(ownerPersonId) && positive(ownerRevision), 'OWNER_REQUIRED')
  return Object.freeze({ baseUrl: address(binding.baseUrl), ...result, ownerPersonId, ownerRevision })
}

export function checkStatus(data, binding) {
  const result = scope(data, binding)
  sequence(data.headSeq)
  return { ...result, headSeq: data.headSeq }
}

export function verifyMessage(m, binding) {
  const incoming = m?.fromActorId === binding.peerActorId && m?.toActorId === binding.actorId
  const outgoing = m?.fromActorId === binding.actorId && m?.toActorId === binding.peerActorId
  requireBridge((incoming || outgoing) && m.channel === 'friend' && (!m.fromMemberKind || m.fromMemberKind === 'actor'), 'PRIVATE_SCOPE_CHANGED')
  requireBridge(id(m.messageId) && sequence(m.conversationSeq) > 0n && typeof m.content === 'string' && m.content.length <= 512)
  return incoming
}

async function request(base, path, { token, body, signal, fetchImpl = globalThis.fetch } = {}) {
  const timeout = AbortSignal.timeout(15000)
  const headers = { accept: 'application/json' }
  if (token) headers.authorization = 'Bearer ' + token
  if (body) headers['content-type'] = 'application/json'
  try {
    const response = await fetchImpl(base + '/v1/private-bridge/' + path, {
      method: body ? 'POST' : 'GET', headers, redirect: 'manual', cache: 'no-store',
      body: body && JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const status = response.status
    requireBridge(!response.redirected && !(status >= 300 && status < 400), 'BRIDGE_REDIRECT')
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (status === 401 || status === 403) throw new BridgeError('PRIVATE_ACCESS_DENIED')
      if (status === 404 && path === 'capability') throw new BridgeError('BRIDGE_UNAVAILABLE')
      throw new BridgeError(status >= 500 || status === 408 || status === 429 ? 'BRIDGE_OFFLINE' : 'BRIDGE_REJECTED')
    }
    let result
    try { result = await response.json() }
    catch { throw new BridgeError(path === 'capability' ? 'BRIDGE_UNAVAILABLE' : 'INVALID_BRIDGE_RESPONSE') }
    requireBridge(result?.ok !== false, 'BRIDGE_REJECTED')
    requireBridge(result?.ok === true && result.data)
    return result.data
  } catch (e) {
    // 不把网络错误、令牌、聊天或响应页带到日志和面板。
    if (e instanceof BridgeError) throw e
    throw new BridgeError('BRIDGE_OFFLINE')
  }
}

export async function discoverPrivateBridge(baseUrl, { signal, fetchImpl } = {}) {
  const base = address(baseUrl)
  const data = await request(base, 'capability', { signal, fetchImpl })
  requireBridge(data.version === 1 && uuid.test(data.serverId), 'BRIDGE_UNAVAILABLE')
  return { baseUrl: base, serverId: data.serverId, version: 1 }
}

export function createBridgeApi({ baseUrl, token, serverId, signal, fetchImpl, guard = () => {} }) {
  const base = address(baseUrl)
  requireBridge(uuid.test(serverId) && typeof token === 'string' && /^wpb_[A-Za-z0-9_-]{43}$/.test(token), 'PRIVATE_CREDENTIAL_REQUIRED')
  async function verify() {
    guard()
    const found = await discoverPrivateBridge(base, { signal, fetchImpl })
    guard()
    requireBridge(found.serverId === serverId, 'SERVER_CHANGED')
  }
  async function call(path, body, beforePost) {
    await verify()
    guard()
    beforePost?.()
    const data = await request(base, path, { token, body, signal, fetchImpl })
    guard()
    requireBridge(data.serverId === serverId, 'SERVER_CHANGED')
    return data
  }
  return {
    wsUrl: base.replace(/^http/, 'ws') + '/v1/ws',
    verify,
    status: async binding => checkStatus(await call('status'), binding),
    async history(binding, after, through) {
      const path = `history?afterSeq=${sequence(after)}&throughSeq=${sequence(through)}&limit=50`
      const data = await call(path)
      checkStatus(data, binding)
      requireBridge(data.throughSeq === through && sequence(data.headSeq) >= sequence(through), 'INVALID_SEQUENCE')
      const messages = data.messages
      requireBridge(Array.isArray(messages) && messages.length > 0 && messages.length <= 50, 'SEQUENCE_GAP')
      let cursor = sequence(after)
      for (const message of messages) {
        verifyMessage(message, binding)
        requireBridge(sequence(message.conversationSeq) === ++cursor && cursor <= sequence(through), 'SEQUENCE_GAP')
      }
      return messages
    },
    async send(binding, content, requestId, beforePost) {
      requireBridge(positive(content) && content.length <= 512 && !/^\/wudu-bind/i.test(content), 'INVALID_CONTENT')
      requireBridge(positive(requestId) && /^[A-Za-z0-9._:-]{1,128}$/.test(requestId), 'INVALID_REQUEST_ID')
      const data = await call('send', { content, requestId }, beforePost)
      scope(data, binding)
      requireBridge(!verifyMessage({ ...data, content }, binding), 'PRIVATE_SCOPE_CHANGED')
      const { messageId, conversationSeq, ts } = data
      return { messageId, conversationSeq, ts, requestId }
    },
  }
}

export async function probePrivateBridge(options) {
  return createBridgeApi(options).status()
}
