import { executingPlugin, runPlugin } from '../../../../src/core/module/context/execution.ts'
import { reconnectDelay, retryNotice } from '../../heartbeat.ts'
import { standaloneTimers } from '../../../../src/core/module/kernel/scheduler.ts'
import type { AdapterRuntime } from '../../../../src/types/adapter/adapter.ts'

export interface SatoriLogger {
  debug: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface SatoriUser {
  id: string
  name?: string
  nick?: string
  avatar?: string
  is_bot?: boolean
}

export interface SatoriChannel {
  id: string

  type?: number
  name?: string
}

export interface SatoriGuild {
  id: string
  name?: string
}

export interface SatoriMessage {
  id: string
  created_at?: number
  content?: string
}

export interface SatoriEvent {
  sn?: number
  type: string
  timestamp?: number
  login?: SatoriLogin
  channel?: SatoriChannel
  guild?: SatoriGuild
  user?: SatoriUser
  member?: { nick?: string }
  message?: SatoriMessage

  [key: string]: unknown
}

export class SatoriHttpError extends Error {
  readonly status: number
  constructor(status: number, route: string, detail: string) {
    super('Satori ' + route + ' 失败：HTTP ' + status + ' ' + detail.slice(0, 200))
    this.status = status
  }
}

export interface SatoriLogin {
  sn?: number
  adapter?: string
  user?: SatoriUser
  platform?: string
  status?: number
  features?: string[]
}

export interface SatoriClientOptions {
  timers?: AdapterRuntime['timers']
  endpoint: string
  token?: string

  platform?: string

  selfId?: string
  log: SatoriLogger

  heartbeatMs?: number

  maxBackoffMs?: number

  webSocketImpl?: typeof WebSocket
  onEvent?: (event: SatoriEvent) => void
  onReady?: (logins: SatoriLogin[]) => void

  onDown?: (reason: string) => void
}

const OP_EVENT = 0
const OP_PING = 1
const OP_PONG = 2
const OP_IDENTIFY = 3
const OP_READY = 4

interface Endpoints {
  http: string
  ws: string
}

export function satoriEndpoints(endpoint: string): Endpoints {
  const url = new URL(String(endpoint || '').trim())
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw Error('请输入 HTTP 或 WebSocket 服务地址')
  const secure = url.protocol === 'wss:' || url.protocol === 'https:'
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  return {
    http: `${secure ? 'https' : 'http'}://${url.host}${path}`,
    ws: `${secure ? 'wss' : 'ws'}://${url.host}${path}/v1/events`,
  }
}

export class SatoriClient {
  private readonly owner = executingPlugin()
  private readonly options: SatoriClientOptions
  private readonly endpoints: Endpoints
  private socket: WebSocket | null = null
  private closed = false
  private attempt = 0
  private cancelPing?: () => void
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private lastSn: number | undefined
  private lastPongAt = 0
  private logins: SatoriLogin[] = []
  private login?: SatoriLogin
  private cancelHandshake?: (reason?: string) => void
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private readonly WebSocketImpl: typeof WebSocket

  constructor(options: SatoriClientOptions) {
    this.options = options
    this.endpoints = satoriEndpoints(options.endpoint)
    this.WebSocketImpl = options.webSocketImpl ?? WebSocket
  }

  get connected(): boolean {
    return (
      Boolean(this.socket) &&
      this.socket?.readyState === this.WebSocketImpl.OPEN &&
      this.logins.length > 0
    )
  }

  async connect(): Promise<SatoriLogin[]> {
    if (this.socket || this.reconnectTimer) throw new Error('Satori 客户端已经在连接中，先 close() 再重连')
    this.closed = false
    return this.open()
  }

  close(): void {
    this.cancelHandshake?.()
    this.closed = true
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    this.logins = []
    if (socket) {
      socket.onclose = null
      socket.onopen = null

      socket.onerror = () => {}
      socket.onmessage = null
      try {
        socket.close(1000, 'client closed')
      } catch {}
    }
  }

  bindLogin(login: SatoriLogin): void {
    this.login = login
  }

  async call<T = unknown>(route: string, params: Record<string, unknown> = {}): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.options.token) headers.authorization = `Bearer ${this.options.token}`
    const login = this.login ?? (this.logins.length === 1 ? this.logins[0] : undefined)
    const platform = login?.platform || this.options.platform
    const selfId = login?.user?.id || this.options.selfId
    if (platform) headers['satori-platform'] = platform
    if (selfId) headers['satori-user-id'] = selfId

    const response = await runPlugin(this.owner, () => fetch(`${this.endpoints.http}/v1/${route}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(params ?? {}),
    }))
    const text = await response.text()
    if (!response.ok) throw new SatoriHttpError(response.status, route, text)
    let body: Record<string, any> = {}
    try {
      body = text ? JSON.parse(text) : {}
    } catch {
      throw new Error(`Satori ${route} 返回的不是 JSON：${text.slice(0, 200)}`)
    }
    if (body?.error)
      throw new Error(
        `Satori ${route} 报错：${body.error.code ?? ''} ${body.error.message ?? ''}`.trim(),
      )
    if (route.startsWith('internal/')) return body as T

    if (route.endsWith('.list') && Array.isArray(body?.data)) return body as T
    return (body?.data ?? body) as T
  }

  private open(): Promise<SatoriLogin[]> {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error: Error | null, logins?: SatoriLogin[]) => {
        if (settled) return
        settled = true
        clearTimeout(this.handshakeTimer)
        this.cancelHandshake = undefined
        error ? reject(error) : resolve(logins ?? [])
      }

      const socket = runPlugin(this.owner, () => new this.WebSocketImpl(this.endpoints.ws))
      this.socket = socket
      this.cancelHandshake = (reason) => finish(new Error(reason || 'Satori 连接已关闭'))
      this.handshakeTimer = setTimeout(() => {
        if (this.socket !== socket || settled) return
        this.drop(socket, 'Satori 握手超时')
      }, 15_000)
      this.handshakeTimer.unref?.()

      socket.onopen = () => {
        if (this.closed || this.socket !== socket) return
        this.options.log.debug(`Satori 已连上 ${this.endpoints.ws}，发送 IDENTIFY`)
        const identify: Record<string, unknown> = {
          op: OP_IDENTIFY,
          body: { token: this.options.token },
        }

        if (this.lastSn !== undefined) (identify.body as Record<string, unknown>).sn = this.lastSn
        try {
          socket.send(JSON.stringify(identify))
        } catch {
          this.drop(socket, 'Satori 鉴权请求发送失败')
        }
      }

      socket.onmessage = (event) => {
        if (this.closed || this.socket !== socket) return
        let packet: { op?: number; body?: any }
        try {
          packet = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (packet.op === OP_READY) {
          this.logins = Array.isArray(packet.body?.logins) ? packet.body.logins : []
          this.startHeartbeat()
          this.options.log.info(
            `Satori READY：${this.logins.map((login) => login.user?.id ?? '?').join(', ') || '无登录'}`,
          )
          this.options.onReady?.(this.logins)
          finish(null, this.logins)
          return
        }
        if (packet.op === OP_PONG) {
          this.attempt = 0
          this.lastPongAt = Date.now()
          return
        }
        if (packet.op !== OP_EVENT) return
        const payload = packet.body as SatoriEvent
        if (payload && typeof payload.sn === 'number') this.lastSn = payload.sn
        try {
          this.options.onEvent?.(payload)
        } catch (error) {
          this.options.log.warn('Satori 事件处理出错：', String((error as Error)?.message ?? error))
        }
      }

      socket.onerror = () => {
        this.drop(socket, 'Satori WebSocket 出错')
      }

      socket.onclose = (event) => {
        const reason = `code=${event.code} ${event.reason || ''}`.trim()
        this.drop(socket, reason)
      }
    })
  }

  private drop(socket: WebSocket, reason: string): void {
    if (this.socket !== socket || this.closed) return
    this.socket = null
    this.logins = []
    this.clearTimers()
    this.cancelHandshake?.(reason)
    try {
      if (socket.readyState < 2) socket.close(4001, reason)
    } catch {}
    this.scheduleReconnect(reason)
  }

  private startHeartbeat(): void {
    this.clearTimers()
    const requested = Number(this.options.heartbeatMs) || 5000
    const interval = Number.isSafeInteger(requested) ? Math.max(1000, requested) : 5000
    this.lastPongAt = Date.now()
    let lastTick = this.lastPongAt
    let deferredPong: number | undefined

    const ctx = this.options.timers ?? standaloneTimers
    this.cancelPing = ctx.setInterval(() => {
      const socket = this.socket
      if (!socket) return
      if (socket.readyState !== this.WebSocketImpl.OPEN) {
        this.drop(socket, 'Satori 连接已关闭')
        return
      }

      // 同步加载插件或系统唤醒会同时延迟心跳和收包。给积压的 PONG 一次处理机会。
      const now = Date.now()
      const delayed = now - lastTick > interval * 1.5
      lastTick = now
      const expired = now - this.lastPongAt > interval * 2.5
      if (expired && (!delayed || deferredPong === this.lastPongAt)) {
        this.options.log.warn('Satori 心跳超时，主动断开重连')
        this.drop(socket, 'Satori 心跳超时')
        return
      }
      try {
        deferredPong = expired ? this.lastPongAt : undefined
        socket.send(JSON.stringify({ op: OP_PING }))
      } catch {
        this.drop(socket, 'Satori 心跳发送失败')
      }
    }, interval, 'Satori 心跳')
  }

  private scheduleReconnect(reason: string): void {
    if (this.closed || this.reconnectTimer) return
    const max = Math.max(1000, Number(this.options.maxBackoffMs) || 60_000)
    const delay = reconnectDelay(++this.attempt, max)
    this.options.log.warn(`Satori ${Math.round(delay / 1000)} 秒后重连（第 ${this.attempt} 次）`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closed) return
      this.open().catch(() => {
        if (!this.socket) this.scheduleReconnect('无法建立 Satori 连接')
      })
    }, delay)
    this.reconnectTimer.unref?.()
    this.options.onDown?.(retryNotice(reason, delay))
  }

  private clearTimers(): void {
    clearTimeout(this.handshakeTimer)
    this.cancelPing?.()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.cancelPing = undefined
    this.reconnectTimer = null
  }
}

export async function discoverSatoriLogins(endpoint: string, token?: string) {
  const quiet = () => {}
  const client = new SatoriClient({
    endpoint,
    token,
    log: { info: quiet, warn: quiet, error: quiet, debug: quiet },
  })

  const timeout = setTimeout(() => client.close(), 6000)
  try {
    return (await client.connect())
      .filter((login) => login.platform && login.user?.id)
      .map((login) => ({
        platform: login.platform,
        selfId: String(login.user.id),
        name: login.user.nick || login.user.name || '',
        online: login.status == null || login.status === 1,
      }))
  } finally {
    clearTimeout(timeout)
    client.close()
  }
}
