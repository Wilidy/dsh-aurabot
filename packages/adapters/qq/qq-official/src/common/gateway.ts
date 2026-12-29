import { standaloneTimers } from '../../../../../../src/core/module/kernel/scheduler.ts'
import { reconnectDelay } from '../../../../heartbeat.ts'
import type { AdapterRuntime } from '../../../../../../src/types/adapter/adapter.ts'

export const QQ_OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const

export interface GatewaySocket {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    handler: (event: any) => void,
  ): void
}

export type GatewaySocketFactory = (url: string) => GatewaySocket

export interface QQGatewayOptions {
  timers?: AdapterRuntime['timers']
  url: string

  token: () => Promise<string>
  intents: number
  log?: (message: string) => void

  invalidateToken?: () => void
  onDown?: (reason: string, retryMs?: number) => void
  onDispatch: (type: string, data: Record<string, any>, sn?: number) => void
  socketFactory?: GatewaySocketFactory

  maxRetries?: number

  readyTimeoutMs?: number
}

interface GatewayPayload {
  op: number
  s?: number
  t?: string
  d?: any
}

export class QQGateway {
  private readonly options: QQGatewayOptions
  private socket: GatewaySocket | null = null
  private seq: number | null = null
  private sessionId = ''
  private resuming = false
  private failedResumes = 0
  private cancelHeartbeat?: () => void
  private missedAcks = 0
  private retries = 0
  private closed = false
  private handshakeTimer?: ReturnType<typeof setTimeout>
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private errorTimer?: ReturnType<typeof setTimeout>
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null

  constructor(options: QQGatewayOptions) {
    this.options = options
  }

  connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('QQ 网关已关闭'))
    return new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
      const timeoutMs = this.options.readyTimeoutMs ?? 20_000
      this.handshakeTimer = setTimeout(() => {
        this.rejectReady(new Error(`QQ 网关 ${timeoutMs}ms 内没有收到 READY`))
      }, timeoutMs)
      this.handshakeTimer.unref?.()
      this.open()
    })
  }

  close(): void {
    this.rejectReady(new Error('QQ 网关已关闭'))
  }

  private connectionFailure(reason: string, error: unknown) {
    if (this.readyReject) this.rejectReady(asError(error))
    else this.scheduleReconnect(reason)
  }

  private open(): void {
    const factory: GatewaySocketFactory =
      this.options.socketFactory ?? ((url) => new WebSocket(url) as unknown as GatewaySocket)
    let socket: GatewaySocket
    try {
      socket = factory(this.options.url)
    } catch (error) {
      this.connectionFailure('创建连接失败', error)
      return
    }
    this.socket = socket
    if (!this.readyReject) {
      this.handshakeTimer = setTimeout(() => {
        if (socket === this.socket) this.scheduleReconnect('重连握手超时')
      }, this.options.readyTimeoutMs ?? 20_000)
      this.handshakeTimer.unref?.()
    }

    socket.addEventListener('message', (event) => {
      if (this.socket === socket && !this.closed) this.onMessage(event)
    })
    socket.addEventListener('close', (event) => {
      if (this.socket === socket) this.onClose(event?.code)
    })
    socket.addEventListener('error', (event) => {
      if (socket !== this.socket || this.errorTimer) return
      this.options.log?.(`QQ 网关出错：${describeError(event)}`)
      // Prefer the close frame's code, but do not wait indefinitely for it.
      this.errorTimer = setTimeout(() => {
        if (socket === this.socket) this.scheduleReconnect('连接异常')
      }, 250)
      this.errorTimer.unref?.()
    })
  }

  private clearSession(): void {
    this.sessionId = ''
    this.seq = null
    this.resuming = false
    this.failedResumes = 0
  }

  private onClose(code?: number): void {
    // QQBot WebSocket close policy: tencent-connect/qqbot-nodejs USAGE.md §7.3
    if (code === 4914 || code === 4915) {
      const reason = code === 4914 ? '机器人已下线或仅限沙箱（4914）' : '机器人已被封禁（4915）'
      this.rejectReady(new Error(reason))
      this.options.log?.(`QQ 网关${reason}，已停止重连，请检查开放平台状态`)
      this.options.onDown?.(reason)
      return
    }
    if (code === 4008) {
      this.resuming = false
      this.scheduleReconnect('触发限流（4008）', 60_000)
      return
    }
    if (code === 4004) {
      this.options.invalidateToken?.()
      this.scheduleReconnect('令牌失效（4004），重新获取令牌')
      return
    }
    if (code === 4006 || code === 4007 || code === 4009 || (code >= 4900 && code <= 4913)) {
      this.clearSession()
      this.options.invalidateToken?.()
      this.scheduleReconnect(`会话失效（${code}），重新鉴权`)
      return
    }
    this.scheduleReconnect(code ? `连接断开（${code}）` : '连接断开')
  }

  private onMessage(event: any): void {
    let payload: GatewayPayload
    try {
      payload = JSON.parse(String(event?.data ?? '')) as GatewayPayload
    } catch {
      this.options.log?.('QQ 网关收到非 JSON 数据，已忽略')
      return
    }
    if (typeof payload?.op !== 'number') return
    if (typeof payload.s === 'number') this.seq = payload.s

    switch (payload.op) {
      case QQ_OP.HELLO:
        this.startHeartbeat(Number(payload.d?.heartbeat_interval) || 30_000)
        void this.identify()
        return
      case QQ_OP.HEARTBEAT_ACK:
        this.missedAcks = 0
        return
      case QQ_OP.HEARTBEAT:
        this.sendHeartbeat(false)
        return
      case QQ_OP.RECONNECT:
        this.scheduleReconnect('服务端要求重连')
        return
      case QQ_OP.INVALID_SESSION:
        if (payload.d !== true) this.clearSession()
        this.scheduleReconnect(payload.d === true ? '尝试恢复会话' : '会话失效，重新鉴权', 3000)
        return
      case QQ_OP.DISPATCH:
        this.dispatch(payload)
        return
      default:
        return
    }
  }

  private dispatch(payload: GatewayPayload): void {
    const type = String(payload.t ?? '')
    const data = (payload.d ?? {}) as Record<string, any>
    if (type === 'READY') {
      this.sessionId = String(data.session_id ?? '')
    }
    if (type === 'READY' || type === 'RESUMED') {
      clearTimeout(this.handshakeTimer)
      this.resuming = false
      this.failedResumes = 0
      this.retries = 0
      this.readyResolve?.()
      this.readyResolve = null
      this.readyReject = null
    }
    this.options.onDispatch(type, data, payload.s ?? undefined)
  }

  private async identify(): Promise<void> {
    const socket = this.socket
    if (!socket) return
    let token: string
    try {
      token = await this.options.token()
    } catch (error) {
      if (socket !== this.socket || this.closed) return
      this.connectionFailure('获取 token 失败', error)
      return
    }
    if (socket !== this.socket || this.closed) return
    const payload =
      this.sessionId && this.seq !== null
        ? {
            op: QQ_OP.RESUME,
            d: { token: `QQBot ${token}`, session_id: this.sessionId, seq: this.seq },
          }
        : {
            op: QQ_OP.IDENTIFY,
            d: {
              token: `QQBot ${token}`,
              intents: this.options.intents,
              shard: [0, 1],
              properties: { $os: process.platform, $browser: 'aurabot', $device: 'aurabot' },
            },
          }
    try {
      this.resuming = payload.op === QQ_OP.RESUME
      socket.send(JSON.stringify(payload))
    } catch (error) {
      this.connectionFailure('鉴权发送失败', error)
    }
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat()
    const interval = Number.isSafeInteger(intervalMs) ? Math.max(5_000, intervalMs) : 30_000

    const ctx = this.options.timers ?? standaloneTimers
    this.cancelHeartbeat = ctx.setInterval(() => this.sendHeartbeat(true), interval, 'QQ 官方网关心跳')
  }

  private stopHeartbeat(): void {
    this.cancelHeartbeat?.()
    this.cancelHeartbeat = undefined
    this.missedAcks = 0
  }

  private sendHeartbeat(checkAck = true): void {
    if (!this.socket) return
    if (this.socket.readyState >= 2) {
      this.scheduleReconnect('连接已关闭')
      return
    }
    if (checkAck) {
      if (this.missedAcks >= 2) {
        this.scheduleReconnect('心跳超时')
        return
      }
      this.missedAcks += 1
    }
    try {
      this.socket.send(JSON.stringify({ op: QQ_OP.HEARTBEAT, d: this.seq }))
    } catch {
      this.scheduleReconnect('心跳发送失败')
    }
  }

  private scheduleReconnect(reason: string, minDelay = 0): void {
    if (this.closed) return
    clearTimeout(this.reconnectTimer)
    if (!this.readyReject) clearTimeout(this.handshakeTimer)
    // Some gateways drop an unusable RESUME without sending INVALID_SESSION.
    if (this.resuming && ++this.failedResumes >= 2) {
      this.clearSession()
      reason += '，连续恢复失败，重新鉴权'
    }
    this.resuming = false
    this.dropSocket()
    const max = this.options.maxRetries ?? 3
    if (this.readyReject && this.retries >= max) {
      this.rejectReady(new Error(`QQ 网关重连 ${max} 次仍失败：${reason}`))
      this.options.onDown?.(reason)
      return
    }
    this.retries += 1
    const backoff = this.readyReject
      ? Math.min(120_000, 1_000 * 2 ** Math.min(this.retries - 1, 7))
      : reconnectDelay(this.retries)
    const delay = Math.max(minDelay, backoff)
    this.options.onDown?.(reason, delay)
    if (this.closed) return
    this.options.log?.(`QQ 网关${reason}，${delay}ms 后第 ${this.retries} 次重连`)
    this.reconnectTimer = setTimeout(() => {
      if (!this.closed) this.open()
    }, delay)
    this.reconnectTimer.unref?.()
  }

  private dropSocket() {
    clearTimeout(this.errorTimer)
    this.errorTimer = undefined
    const socket = this.socket
    this.socket = null
    this.stopHeartbeat()
    try {
      socket?.close()
    } catch {}
  }

  private rejectReady(error: Error): void {
    this.closed = true
    clearTimeout(this.reconnectTimer)
    clearTimeout(this.handshakeTimer)
    this.dropSocket()
    this.readyReject?.(error)
    this.readyReject = null
    this.readyResolve = null
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function describeError(event: unknown): string {
  const message = (event as { message?: unknown } | undefined)?.message
  return message ? String(message) : '未知错误'
}
