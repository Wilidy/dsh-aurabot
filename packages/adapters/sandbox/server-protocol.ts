import type { PluginTheme } from '../../../src/core/config/plugin-themes.ts'
import http from 'node:http'

export const sandboxFeatures = [
  'message.create',
  'user.channel.create',
  'user.get',
  'friend.list',
  'guild.get',
  'guild.list',
  'guild.member.list',
  'channel.get',
  'channel.list',
  'message.get',
  'message.list',
  'message.delete',
  'message.update',
]

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
export const MAX_MESSAGES = 300

export interface SandboxServerOptions {
  themes?: () => Record<string, PluginTheme>
  commands?: (actor: {
    userId: string
    channelId: string
    type: 'group' | 'private'
  }) => { name: string; description?: string }[]
  database?: string
  storage?: import('minato').Database
  storeScope?: string
  host?: string
  port?: number
  publish?: (server: http.Server) => Promise<{ dispose: () => void }>
  token?: string
  selfId?: string
  selfName?: string
  platform?: string
  defaultUserId?: string
  defaultUserName?: string
  warn?: (message: string) => void
  log?: (message: string) => void
}

export interface SocketConn {
  socket: any
  pending: Buffer
  authed: boolean
}

export const escapeXml = (text: string) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

export function frame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  if (payload.length < 65536) {
    const head = Buffer.alloc(4)
    head[0] = 0x81
    head[1] = 126
    head.writeUInt16BE(payload.length, 2)
    return Buffer.concat([head, payload])
  }
  const head = Buffer.alloc(10)
  head[0] = 0x81
  head[1] = 127
  head.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([head, payload])
}

export function decodeFrames(buffer: Buffer): {
  frames: Array<{ opcode: number; text: string }>
  rest: Buffer
} {
  const frames: Array<{ opcode: number; text: string }> = []
  let cursor = 0
  while (cursor + 2 <= buffer.length) {
    const first = buffer[cursor]
    const second = buffer[cursor + 1]
    const opcode = first & 0x0f
    const masked = (second & 0x80) === 0x80
    let length = second & 0x7f
    let offset = cursor + 2
    if (length === 126) {
      if (offset + 2 > buffer.length) break
      length = buffer.readUInt16BE(offset)
      offset += 2
    } else if (length === 127) {
      if (offset + 8 > buffer.length) break
      length = Number(buffer.readBigUInt64BE(offset))
      offset += 8
    }
    const maskLength = masked ? 4 : 0
    if (offset + maskLength + length > buffer.length) break
    const mask = masked ? buffer.subarray(offset, offset + 4) : null
    offset += maskLength
    const payload = Buffer.from(buffer.subarray(offset, offset + length))
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
    frames.push({ opcode, text: payload.toString('utf8') })
    cursor = offset + length
  }
  return { frames, rest: buffer.subarray(cursor) }
}

export class RequestError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function readBody(req: http.IncomingMessage, limit = 1024 * 1024): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
    })
    req.on('end', () => {
      if (size > limit) return reject(new RequestError(413, '消息超过大小限制'))
      const text = chunks.length ? Buffer.concat(chunks).toString('utf8') : ''
      try {
        resolve(text ? JSON.parse(text) : {})
      } catch {
        reject(new RequestError(400, '无效的消息 JSON'))
      }
    })
    req.on('error', reject)
  })
}

export interface SatoriRoutes {
  request: http.RequestListener
  upgrade(req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void
}
