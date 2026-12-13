import { randomUUID } from 'node:crypto'
import { createTitleCaseWebSocket } from '../../core/ws-client.js'
import { BridgeError, checkStatus, createBridgeApi, freezeBinding, requireBridge, sequence, verifyMessage } from './bridge-api.js'
import { createBridgeInbox } from './bridge-inbox.js'

export { BridgeError, discoverPrivateBridge, probePrivateBridge } from './bridge-api.js'

// 面板解绑或放弃已成功确认但未完成本地身份写入的绑定，不需要再次提供私聊令牌。
export function revokePrivateBridge({ dataDir, binding }) {
  createBridgeInbox({ dataDir, binding: freezeBinding(binding) }).revoke()
}

const retryable = new Set(['BRIDGE_OFFLINE', 'SEQUENCE_GAP'])
const fault = e => e instanceof BridgeError ? e : new BridgeError('PRIVATE_BRIDGE_ERROR')

// 此对象只对应一个不可变的绑定快照与一个令牌。切换线路或轮换后用新快照创建新实例。
export function createPrivateBridge({
  dataDir, binding: snapshot, token, isCurrent, onMessage, onState,
  fetchImpl, createSocket = createTitleCaseWebSocket, now = Date.now,
  heartbeatMs = 15000, authTimeoutMs = 10000, retryMs = 1000,
}) {
  const binding = freezeBinding(snapshot)
  requireBridge(typeof isCurrent === 'function', 'BINDING_GUARD_REQUIRED')
  const inbox = createBridgeInbox({ dataDir, binding, now })
  const controller = new AbortController()
  const api = createBridgeApi({ ...binding, token, signal: controller.signal, fetchImpl, guard })
  let state = 'idle'
  let code
  let leased = false
  let socket
  let cancelHandshake
  let heartbeat
  let retry
  let failures = 0
  let running
  let dirty = false

  function guard() {
    requireBridge(!controller.signal.aborted && isCurrent(binding) === true, 'BINDING_INACTIVE')
    if (leased) inbox.cursor() // 每次异步操作后拒绝被新代替换的旧实例。
  }
  function report(next, reason) {
    state = next
    code = reason
    try { onState?.({ state, code }) } catch { /* 状态显示不影响传输 */ }
  }
  function inspect() {
    return { state, code, ...inbox.inspect() }
  }
  async function anchorCursor() {
    const { headSeq } = await api.status(binding)
    guard()
    return inbox.anchor(headSeq)
  }
  async function prepareChallenge() {
    const { headSeq } = await api.status(binding)
    guard()
    return inbox.prepare(headSeq)
  }
  async function confirmChallenge() {
    const { headSeq } = await api.status(binding)
    guard()
    let cursor = inbox.challengeCursor()
    requireBridge(sequence(cursor) <= sequence(headSeq), 'SEQUENCE_REGRESSED')
    while (cursor !== headSeq) {
      const messages = await api.history(binding, cursor, headSeq)
      guard()
      const seq = inbox.confirm(cursor, messages)
      if (seq) return { confirmed: true, binding, seq }
      cursor = messages.at(-1).conversationSeq
    }
    return { confirmed: false, binding }
  }

  // 直播只发出补拉信号。所有正文和顺序均从同一已提交上界正向读，重复帧、乱序帧无需额外去重。
  async function drain() {
    do {
      dirty = false
      const { headSeq } = await api.status(binding)
      guard()
      let cursor = inbox.cursor()
      requireBridge(sequence(cursor) <= sequence(headSeq), 'SEQUENCE_REGRESSED')
      while (cursor !== headSeq) {
        const messages = await api.history(binding, cursor, headSeq)
        guard()
        cursor = inbox.receive(cursor, messages)
      }
      while (onMessage && state === 'online') {
        guard()
        const entry = inbox.take()
        if (!entry) break
        let result
        try { result = await onMessage(entry) } catch { /* 未获确切接收证明，留待核查。 */ }
        guard()
        const status = result === 'acknowledged' || result === 'pending' ? result : 'uncertain'
        inbox.settle(entry.key, status)
        if (status === 'pending') return // 明确未被接收，下一次同步再试，不能空转。
      }
    } while (dirty && state === 'online')
  }
  function sync() {
    guard()
    requireBridge(state === 'online', 'BRIDGE_NOT_READY')
    dirty = true
    if (!running) running = drain().catch(e => {
      disconnect(e)
      throw fault(e)
    }).finally(() => { running = null })
    return running
  }
  function closeSocket() {
    clearInterval(heartbeat)
    const ws = socket
    socket = null
    cancelHandshake?.()
    try { ws?.close() } catch { /* 已断开 */ }
  }
  function stop(reason) {
    if (controller.signal.aborted) return
    controller.abort()
    clearTimeout(retry)
    closeSocket()
    if (leased) inbox.release()
    leased = false
    report(reason ? 'blocked' : 'stopped', reason)
  }
  function disconnect(error) {
    if (controller.signal.aborted) return
    const detail = fault(error)
    if (!retryable.has(detail.code)) return stop(detail.code)
    if (state === 'reconnecting') return
    closeSocket()
    report('reconnecting', detail.code)
    const delay = Math.min(60000, retryMs * (2 ** Math.min(failures++, 7)))
    retry = setTimeout(() => { connect().catch(disconnect) }, delay)
    retry.unref?.()
  }
  function wake() {
    if (state === 'online') {
      try { sync().catch(disconnect) } catch (e) { disconnect(e) }
    } else dirty = true
  }
  function authenticate(ws) {
    return new Promise((resolve, reject) => {
      let authenticated = false
      let pong = true
      const requestId = randomUUID()
      function finish(error) {
        clearTimeout(timer)
        cancelHandshake = null
        if (error) reject(error)
        else resolve()
      }
      function fail(error = new BridgeError('BRIDGE_OFFLINE')) {
        if (ws !== socket) return
        if (authenticated) disconnect(error)
        else finish(error)
      }
      cancelHandshake = () => finish(new BridgeError('BINDING_INACTIVE'))
      const timer = setTimeout(() => fail(), authTimeoutMs)
      ws.addEventListener('error', () => fail())
      ws.addEventListener('close', event => {
        if (event.code === 4409) fail(new BridgeError('LISTENER_REPLACED'))
        else if (event.code === 4401) fail(new BridgeError('PRIVATE_ACCESS_DENIED'))
        else fail()
      })
      ws.addEventListener('open', () => {
        if (ws !== socket) return
        try {
          guard()
          ws.send(JSON.stringify({ type: 'auth', actionCode: 1, data: { kind: 'private-bridge', token, request_id: requestId } }))
        } catch (e) { fail(fault(e)) }
      })
      ws.addEventListener('message', event => {
        if (ws !== socket) return
        try {
          guard()
          const { type, actionCode, data } = JSON.parse(event.data)
          if (!authenticated) {
            requireBridge(type === 'auth' && actionCode === 1 && data?.code === 'OK' &&
              data.response_id === requestId, 'PRIVATE_ACCESS_DENIED')
            checkStatus(data, binding)
            authenticated = true
            heartbeat = setInterval(() => {
              if (ws !== socket) return
              if (!pong) return fail()
              pong = false
              try {
                guard()
                ws.send(JSON.stringify({ type: 'ping' }))
                wake() // 即使没有后续直播帧，也能补齐最后一条漏信。
              } catch (e) { fail(fault(e)) }
            }, heartbeatMs)
            heartbeat.unref?.()
            finish()
            return
          }
          if (type === 'pong') { pong = true; return }
          if (type === 'Chat' && actionCode === 0) {
            verifyMessage(data, binding)
            wake()
          } else if (type === 'System' || type === 'auth') fail(new BridgeError('PRIVATE_ACCESS_DENIED'))
        } catch (e) { fail(fault(e)) }
      })
    })
  }
  async function connect() {
    guard()
    report('connecting')
    await api.status(binding)
    guard()
    if (!leased) {
      inbox.acquire()
      leased = true
    }
    await api.verify()
    guard()
    const ws = socket = createSocket(api.wsUrl, { maxPayloadBytes: 65536 })
    await authenticate(ws)
    guard()
    if (socket !== ws) return
    report('online')
    await sync()
    failures = 0
  }
  async function start() {
    requireBridge(state === 'idle', 'ALREADY_STARTED')
    try { await connect() } catch (e) {
      disconnect(e)
      if (state !== 'reconnecting') throw fault(e)
    }
    return inspect()
  }
  async function send({ content, requestId }, { sendGuard } = {}) {
    let posted = false
    requireBridge(leased && state === 'online', 'BRIDGE_NOT_READY')
    try {
      // 在 POST 前重新确认作用域和本地主人授权，重试必须复用调用方提供的发送键。
      await api.status(binding)
      guard()
      return await api.send(binding, content, requestId, () => {
        requireBridge(state === 'online' && (!sendGuard || sendGuard() === true), 'REPLY_REVOKED')
        posted = true
      })
    } catch (e) {
      const detail = fault(e)
      detail.certainty = !posted || ['PRIVATE_ACCESS_DENIED', 'BRIDGE_REJECTED'].includes(detail.code) ? 'not-sent' : 'unknown'
      if (['BINDING_INACTIVE', 'PRIVATE_SCOPE_CHANGED', 'SERVER_CHANGED', 'PRIVATE_ACCESS_DENIED'].includes(detail.code)) stop(detail.code)
      throw detail
    }
  }
  function reconcile(key, result) {
    guard()
    requireBridge(leased && ['acknowledged', 'pending'].includes(result), 'INVALID_DELIVERY_STATE')
    return inbox.settle(key, result, 'uncertain')
  }
  return {
    binding, anchorCursor, prepareChallenge, confirmChallenge, start, sync, send, reconcile, state: inspect,
    stop: () => stop(),
    revoke() { stop(); inbox.revoke() },
  }
}
