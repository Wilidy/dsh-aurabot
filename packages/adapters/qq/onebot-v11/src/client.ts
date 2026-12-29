import { DeliveryError, type DeliveryOutcome } from '../../../../../src/core/bot/delivery.ts'
import { reconnectDelay, retryNotice } from '../../../heartbeat.ts'

interface ErrorOptions {
  transport?: boolean
  uncertain?: boolean
}
interface ErrorData {
  message?: string
  wording?: string
  retcode?: number | string
  status?: string
}

type CallOptions = Partial<Record<'timeoutMs' | 'retries', any>>

const DEFAULT_CALL_TIMEOUT_MS = 5 * 60_000

const RETRY_DELAYS = [1000, 3000, 5000]

const MESSAGE_DEDUPE_MS = 60_000

export function messageDedupeKey(event) {
  if (!event || event.post_type !== 'message') return ''
  const id = String(event.message_id ?? '')
  if (!id || id === '0') return ''
  const chat =
    event.message_type === 'group'
      ? `group:${event.group_id ?? ''}`
      : `private:${event.user_id ?? ''}`
  return `${chat}|${id}`
}

export class OneBotError extends DeliveryError {
  action: string

  data: ErrorData

  transport: boolean

  uncertain: boolean

  constructor(
    action: string,
    data: ErrorData,
    { transport = false, uncertain = false }: ErrorOptions = {},
  ) {
    const message = `${action} 失败：${data?.message || data?.wording || data?.retcode || '未知错误'}`
    super(message, deliveryOutcome(data, message, transport, uncertain))
    this.name = 'OneBotError'
    this.action = action
    this.data = data

    this.transport = transport
    this.uncertain = uncertain
  }
}

function deliveryOutcome(
  data: ErrorData,
  message: string,
  transport: boolean,
  uncertain: boolean,
): DeliveryOutcome {
  if (uncertain) return 'unknown'
  const rejected = data?.retcode != null && Number(data.retcode) !== 0
  const reason = data?.message || data?.wording || message
  if (
    (rejected || data?.status === 'failed') &&
    /^NotRainMeow\.Media\.(?:Probe|DecodeSilk) failed: send reply \d+ timed out after \d+ ms$/i.test(
      reason,
    )
  )
    return 'rejected'
  if (rejected && /highway|upload/i.test(reason)) return 'rejected'
  if (/超时|timeout|timed?\s*out/i.test(reason)) return 'unknown'
  return transport || data?.status === 'failed' || rejected ? 'rejected' : 'unknown'
}

const notConnected = (error) =>
  ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(
    error?.cause?.code,
  )

export function createOneBotClient({
  endpoint,
  onEvent,
  onState,
  log,
  retryDelays = RETRY_DELAYS,
}) {
  let ws = null
  let stopped = true
  let timer = null
  let attempts = 0
  let state = 'stopped'
  let echoSeq = 0
  let stopGeneration = 0
  let explicitlyStopped = false
  const pending = new Map()
  const retryWaits = new Set<() => void>()
  const recentMessages = new Map()

  function duplicateMessage(data) {
    const key = messageDedupeKey(data)
    if (!key) return false
    const now = Date.now()
    const expiresAt = recentMessages.get(key)
    if (expiresAt && expiresAt > now) return true
    recentMessages.set(key, now + MESSAGE_DEDUPE_MS)
    if (recentMessages.size > 1000) {
      for (const [k, exp] of recentMessages) if (exp <= now) recentMessages.delete(k)
      while (recentMessages.size > 1000) recentMessages.delete(recentMessages.keys().next().value)
    }
    return false
  }

  const setState = (s, detail?) => {
    if (state === s) return
    state = s
    try {
      onState?.(s, detail)
    } catch (error) {}
  }

  async function callOnce(action, params, timeoutMs, generation) {
    const ep = endpoint()
    if (ep.httpUrl) {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), timeoutMs)
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (ep.httpToken) headers.authorization = `Bearer ${ep.httpToken}`
        const r = await fetch(`${ep.httpUrl.replace(/\/+$/, '')}/${action}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(params),
          signal: ctrl.signal,
        })
        let j
        try {
          j = await r.json()
        } catch (error) {
          if (error.name === 'AbortError') throw error
          throw new OneBotError(
            action,
            { message: `网关响应无法解析（HTTP ${r.status}）` },
            { uncertain: true },
          )
        }
        if (j.status === 'ok' || j.retcode === 0) return j.data
        throw new OneBotError(action, j)
      } catch (error) {
        if (error instanceof OneBotError) throw error

        if (error.name === 'AbortError')
          throw new OneBotError(action, { message: '超时' }, { uncertain: true })
        if (!notConnected(error))
          throw new OneBotError(
            action,
            { message: describeNetError(error, ep) },
            { uncertain: true },
          )
        if (generation !== stopGeneration)
          throw new OneBotError(action, { message: 'QQ 网关客户端已停止' })
        if (ws && ws.readyState === 1) {
          try {
            return await callWs(action, params, timeoutMs)
          } catch (wsError) {
            throw wsError
          }
        }
        throw new OneBotError(action, { message: describeNetError(error, ep) }, { transport: true })
      } finally {
        clearTimeout(t)
      }
    }
    return callWs(action, params, timeoutMs)
  }

  function describeNetError(error, ep) {
    const where = ep.httpUrl || ep.wsUrl || '(没配地址)'
    const why = error?.cause?.code || error?.cause?.message || error?.message || String(error)
    return `连不上 QQ 网关（${where}）：${why}`
  }

  async function call(
    action,
    params = {},
    { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, retries = retryDelays.length }: CallOptions = {},
  ) {
    if (explicitlyStopped) throw new OneBotError(action, { message: 'QQ 网关客户端已停止' })
    const ep0 = endpoint()

    if (!ep0.httpUrl && !ep0.wsUrl) {
      throw new OneBotError(action, { message: '还没配置 QQ 网关地址' }, { transport: true })
    }
    let lastError = null
    const generation = stopGeneration
    const stoppedError = () => new OneBotError(action, { message: 'QQ 网关客户端已停止' })
    for (let i = 0; i <= retries; i++) {
      if (generation !== stopGeneration) throw stoppedError()
      try {
        return await callOnce(action, params, timeoutMs, generation)
      } catch (error) {
        lastError = error
        if (generation !== stopGeneration) throw stoppedError()

        if (!(error instanceof OneBotError) || !error.transport) throw error
        if (i === retries) break
        const wait = retryDelays[i] ?? retryDelays[retryDelays.length - 1]
        log?.warn?.(`${action}：网关暂时连不上，${wait / 1000}s 后重试（${i + 1}/${retries}）`)
        if (generation !== stopGeneration) throw stoppedError()
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            retryWaits.delete(done)
            resolve()
          }
          const timer = setTimeout(done, wait)
          retryWaits.add(done)
        })
      }
    }
    throw lastError
  }

  function callWs(action, params, timeoutMs) {
    if (!ws || ws.readyState !== 1)
      return Promise.reject(
        new OneBotError(action, { message: '没连上 QQ 网关' }, { transport: true }),
      )
    const echo = `ab-${Date.now()}-${++echoSeq}`
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(echo)
        reject(new OneBotError(action, { message: '超时' }, { uncertain: true }))
      }, timeoutMs)
      pending.set(echo, { resolve, reject, t, action })
      try {
        ws.send(JSON.stringify({ action, params, echo }))
      } catch (error) {
        clearTimeout(t)
        pending.delete(echo)
        reject(error)
      }
    })
  }

  function disconnect(sock, reason: string) {
    if (ws !== sock || stopped) return
    ws = null
    clearTimeout(timer)
    for (const [k, p] of pending) {
      clearTimeout(p.t)
      p.reject(new OneBotError(p.action, { message: '连接断开' }, { uncertain: true }))
      pending.delete(k)
    }
    try { sock.close() } catch {}
    schedule(reason)
  }

  function connect() {
    if (stopped) return

    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return
    const ep = endpoint()
    if (!ep.wsUrl) {
      setState('unconfigured', '没有 WS 地址')
      schedule()
      return
    }
    setState('connecting')
    let sock
    try {
      const url = new URL(ep.wsUrl)
      if (ep.wsToken) url.searchParams.set('access_token', ep.wsToken)
      sock = new WebSocket(url.href)
    } catch (error) {
      log.warn('WS 连接失败：', error.message)
      schedule('无法创建 QQ 网关连接，请检查 WebSocket 地址')
      return
    }
    ws = sock
    timer = setTimeout(() => disconnect(sock, '连接 QQ 网关超时'), 15_000)
    sock.onopen = () => {
      if (ws !== sock || stopped) return
      clearTimeout(timer)
      setState('connected')
      log.info('已连上 QQ 网关（WS）')
    }
    sock.onmessage = (ev) => {
      if (ws !== sock) return
      let data
      try {
        data = JSON.parse(
          typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'),
        )
      } catch (error) {
        return
      }
      if (data && data.echo && pending.has(data.echo)) {
        const p = pending.get(data.echo)
        pending.delete(data.echo)
        clearTimeout(p.t)
        if (data.status === 'ok' || data.retcode === 0) p.resolve(data.data)
        else p.reject(new OneBotError(p.action, data))
        return
      }
      if (data && data.post_type) {
        if (duplicateMessage(data)) {
          log.debug?.(`忽略重复消息：${messageDedupeKey(data)}`)
          return
        }
        try {
          onEvent(data)
        } catch (error) {
          log.warn('处理事件出错：', error.message)
        }
      }
    }
    sock.onclose = (ev) => disconnect(sock, 'QQ 网关已断开，状态码 ' + ev.code)
    sock.onerror = () => disconnect(sock, '无法连接 QQ 网关，请检查协议端和 WebSocket 配置')
  }

  function schedule(reason?: string) {
    clearTimeout(timer)
    if (stopped) return
    const delay = reconnectDelay(++attempts)
    if (reason) setState('disconnected', retryNotice(reason, delay))
    if (stopped) return
    log.debug?.(`QQ 网关将在 ${delay / 1000} 秒后进行第 ${attempts} 次重连`)
    timer = setTimeout(connect, delay)
  }

  return {
    call,
    markHealthy() {
      attempts = 0
    },
    isConnected: () => state === 'connected' && ws?.readyState === 1,
    reconnect(reason: string) {
      if (!ws) return
      // 主动重新核对时，旧账号的重试不能跨过断线继续走 HTTP 或新连接。
      stopGeneration++
      for (const done of [...retryWaits]) done()
      disconnect(ws, reason)
    },
    start() {
      if (!stopped) return
      explicitlyStopped = false
      stopped = false
      attempts = 0
      connect()
    },
    stop() {
      stopped = true
      explicitlyStopped = true
      stopGeneration++
      for (const done of [...retryWaits]) done()
      clearTimeout(timer)
      setState('stopped')
      const old = ws
      ws = null
      try {
        old?.close()
      } catch (error) {}

      for (const [k, p] of pending) {
        clearTimeout(p.t)
        p.reject(new OneBotError(p.action, { message: '连接断开' }, { uncertain: true }))
        pending.delete(k)
      }
    },
    restart() {
      this.stop()
      this.start()
    },
    get state() {
      return state
    },
  }
}
