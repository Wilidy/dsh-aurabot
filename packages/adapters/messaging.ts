import { channel } from 'node:diagnostics_channel'
import undici, { ping } from 'undici'
import { withSocketPolicy } from '../../src/core/module/context/network-hook.ts'
import { reconnectDelay, retryNotice } from './heartbeat.ts'
import { isAbsolute, extname } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { fetchImage } from '../../src/core/net/index.ts'
import { mimeOf } from '../../src/core/message/media/inspect.ts'
import { Bot } from '../../src/core/bot/index.ts'
import { normalize } from '../../src/core/message/element/element.ts'
import type { Element, ElementSource } from '../../src/types/core/element.ts'
import type { BotStatus, Capability, SendOptions } from '../../src/types/adapter/bot.ts'

const localSource = (src: string) => isAbsolute(src) || /^file:/i.test(src)

async function readMediaSource(src: string, options: { signal?: AbortSignal; maxBytes?: number }) {
  const local = localSource(src)
  let source = src.replace(/^data:[\w.+/-]+;base64,/i, 'base64://')
  if (local) {
    const path = /^file:/i.test(src) ? fileURLToPath(src) : src
    if (/^(?:\\\\|\/\/)/.test(path)) throw Error('仅支持本机媒体文件')
    source = await realpath(path)
    if (/^(?:\\\\|\/\/)/.test(source) || !(await stat(source)).isFile())
      throw Error('媒体路径必须是本机常规文件')
  }
  return fetchImage(source, { maxBytes: 50 * 1024 * 1024, ...options, allowLocal: local })
}

export async function readImageSource(
  src: string,
  options: { signal?: AbortSignal; maxBytes?: number } = {},
) {
  const bytes = await readMediaSource(src, options)
  if (localSource(src) && !mimeOf(bytes).startsWith('image/')) throw Error('无法识别本机图片格式')
  return bytes
}

export async function mediaBlob(
  src: string,
  signal?: AbortSignal,
  kind: 'image' | 'audio' | 'other' = 'image',
) {
  const bytes =
    kind === 'image'
      ? await readImageSource(src, { signal })
      : await readMediaSource(src, { signal })
  const extension = extname(src).slice(1).toLowerCase()
  const localType =
    localSource(src) &&
    {
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      flac: 'audio/flac',
      mp4: 'video/mp4',
      webm: kind === 'audio' ? 'audio/webm' : 'video/webm',
    }[extension]
  const hint = /^data:([\w./+-]+);base64,/i.exec(src)?.[1]
  return new Blob([Uint8Array.from(bytes)], { type: hint || localType || mimeOf(bytes) })
}

export function fallback(e: Element): string {
  return String(
    e.attrs.content ||
      e.attrs.text ||
      e.attrs.alt ||
      e.children?.map(fallback).join('') ||
      (['voice', 'audio'].includes(e.type)
        ? '[语音]'
        : e.type === 'at'
          ? '@' + (e.attrs.name || e.attrs.id)
          : e.type === 'text'
            ? ''
            : '[' + e.type + ']'),
  )
}

export class MessagingBot extends Bot {
  status: BotStatus = 'online'
  readonly platform: string
  readonly id: string
  readonly selfId: string
  readonly nickname: string
  private capabilities: Capability[]
  private transmit: (
    id: string,
    direct: boolean,
    elements: Element[],
    options?: SendOptions,
  ) => Promise<unknown>

  constructor(
    platform: string,
    id: string,
    selfId: string,
    nickname: string,
    capabilities: Capability[],
    transmit: MessagingBot['transmit'],
  ) {
    super()
    this.platform = platform
    this.id = id
    this.selfId = selfId
    this.nickname = nickname
    this.capabilities = capabilities
    this.transmit = transmit
  }
  get user() {
    return { id: this.selfId, name: this.nickname, isBot: true }
  }
  async getSelf() {
    return this.user
  }
  supports(cap: Capability) {
    return this.capabilities.includes(cap) || Object.hasOwn(this.replyElements ?? {}, cap)
  }
  sendMessage(channel: string, content: ElementSource, options?: SendOptions) {
    return this.transmit(channel, false, normalize(content), options)
  }
  sendPrivateMessage(user: string, content: ElementSource, options?: SendOptions) {
    return this.transmit(user, true, normalize(content), options)
  }
}

export class SubscriptionRejected extends Error {
  readonly temporary: boolean
  constructor(reason: string, temporary = false) {
    super(reason)
    this.temporary = temporary
  }
}

const pong = channel('undici:websocket:pong')

export async function subscribe(
  signal: AbortSignal,
  bot: MessagingBot,
  url: () => string,
  opened: (ws: WebSocket, ready: () => void) => void,
  message: (data: any, ready: () => void) => void,
  status: (reason?: string) => void,
  options: {
    timeout?: number
    retryLimit?: number
    heartbeat?: (ws: WebSocket) => void
    initialNodes?: number
    handshakeTimeout?: number
    heartbeatInterval?: number
  } = {},
) {
  const { timeout = 20000, handshakeTimeout = timeout, heartbeatInterval = 5000 } = options
  let initialNodes = options.initialNodes ?? 1
  let socket: WebSocket | undefined
  let established = false
  let retry: ReturnType<typeof setTimeout>
  let attempts = 0
  let release: (() => void) | undefined
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    function stop() {
      clearTimeout(retry)
      release?.()
      bot.status = 'offline'
      if (!established) reject(signal.reason)
    }
    signal.addEventListener('abort', stop, { once: true })

    function failed(reason: string, permanent = false) {
      if (signal.aborted) return
      if (!established && !permanent && --initialNodes > 0) return connect()
      if (!established || permanent) {
        signal.removeEventListener('abort', stop)
        bot.status = 'error'
        status(reason)
        reject(Error(reason))
        return
      }
      bot.status = 'offline'
      const delay = reconnectDelay(++attempts, options.retryLimit)
      retry = setTimeout(connect, delay)
      retry.unref?.()
      status(retryNotice(reason, delay))
    }

    function connect() {
      if (signal.aborted) return
      let ws: WebSocket
      try {
        const endpoint = url()
        ws = socket = withSocketPolicy(dispatcher => new undici.WebSocket(endpoint, { dispatcher }))
      } catch {
        failed('无法建立 WebSocket 连接')
        return
      }
      ws.binaryType = 'arraybuffer'
      let active = false
      let missed = 0
      let timer = setTimeout(() => drop('WebSocket 握手超时'), handshakeTimeout)
      const onPong = (event: { websocket?: WebSocket }) => {
        if (event.websocket !== ws || socket !== ws) return
        missed = 0
        attempts = 0
      }
      release = () => {
        socket = undefined
        release = undefined
        clearTimeout(timer)
        pong.unsubscribe(onPong)
        try { ws.close() } catch {}
      }
      function drop(reason: string, permanent = false) {
        if (socket !== ws) return
        release()
        failed(reason, permanent)
      }
      function tick() {
        if (socket !== ws) return
        if (ws.readyState !== 1) return drop('WebSocket 连接已关闭')
        if (missed >= 2) return drop('WebSocket 心跳超时')
        try {
          missed++
          ping(ws)
          options.heartbeat?.(ws)
        } catch {
          return drop('WebSocket 心跳发送失败')
        }
        if (socket === ws) timer = setTimeout(tick, heartbeatInterval)
      }
      const ready = () => {
        if (active || socket !== ws) return
        clearTimeout(timer)
        active = established = true
        if (heartbeatInterval > 0) {
          pong.subscribe(onPong)
          timer = setTimeout(tick, heartbeatInterval)
        } else attempts = 0
        bot.status = 'online'
        status()
        resolve()
      }
      ws.onopen = () => {
        if (socket !== ws) return
        clearTimeout(timer)
        timer = setTimeout(() => drop('平台登录超时'), timeout)
        try {
          opened(ws, ready)
        } catch {
          drop('平台登录请求发送失败')
        }
      }
      ws.onmessage = (event) => {
        if (socket !== ws) return
        try {
          message(event.data, ready)
        } catch (error) {
          if (error instanceof SubscriptionRejected) drop(error.message, !established || !error.temporary)
          else drop('平台消息解码或登录失败')
        }
      }
      ws.onerror = () => drop('WebSocket 连接异常')
      ws.onclose = event => drop('WebSocket 已断开' + (event?.code ? '（' + event.code + '）' : ''))
    }
    connect()
  })
  return (data: string | Uint8Array) => {
    if (socket?.readyState !== 1 || bot.status !== 'online') throw Error('机器人未连接')
    socket.send(data)
  }
}
