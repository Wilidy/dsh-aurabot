import type { CompanionRoom } from './protocol.ts'
import type { PluginTheme } from '../../../src/core/config/plugin-themes.ts'
import http from 'node:http'
import { once } from 'node:events'
import crypto from 'node:crypto'
import { openHistory, PAGE_SIZE } from './history.ts'
import { archiveMedia, mediaType } from './media.ts'
import { toText } from '../../../src/core/message/element/element.ts'
import { fromSatori } from '../../../src/core/message/satori/satori.ts'
import { servePage } from './page.ts'
import type { SandboxMessage } from './protocol.ts'
const sandboxFeatures = [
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

export type { SandboxMessage } from './protocol.ts'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_MESSAGES = 300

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

interface SocketConn {
  socket: any
  pending: Buffer
  authed: boolean
}

const escapeXml = (text: string) =>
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

class RequestError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function readBody(req: http.IncomingMessage, limit = 1024 * 1024): Promise<Record<string, any>> {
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

export function createSandboxServer(options: SandboxServerOptions = {}) {
  const host = options.host || '127.0.0.1'
  const hostname =
    host === '0.0.0.0'
      ? '127.0.0.1'
      : host === '::'
        ? '[::1]'
        : host.includes(':')
          ? '[' + host + ']'
          : host
  const boundPort = () => {
    const address = server?.address()
    return !closing && address && typeof address === 'object' ? address.port : 0
  }
  const addressOf = () => {
    const bound = boundPort()
    return bound ? 'http://' + hostname + ':' + bound : ''
  }
  const token = String(options.token || '')
  const selfId = String(options.selfId || 'sandbox-bot')
  const selfName = String(options.selfName || '沙盒机器人')
  const platform = String(options.platform || 'sandbox')
  const defaultUserId = String(options.defaultUserId || 'admin')
  const defaultUserName = String(options.defaultUserName || 'Admin')
  const log = options.log || (() => {})

  let history: Awaited<ReturnType<typeof openHistory>>
  const storeFile = async (file: { data: string; name: string }, sticker = false) => {
    const match = /^data:([\w.+-]+\/[\w.+-]+)?;base64,([a-z\d+/]*={0,2})$/i.exec(file.data)
    if (!match || !file.name || file.name.length > 255) throw Error('无效的附件')
    const bytes = Buffer.from(match[2], 'base64')
    const mime = mediaType(bytes, match[1])
    const path = await history.putAsset(bytes, mime, file.name)
    const isImage = mime.startsWith('image/')
    const tag = isImage
      ? 'img'
      : mime.startsWith('audio/')
        ? 'audio'
        : mime.startsWith('video/')
          ? 'video'
          : 'file'
    const attributes =
      ' title="' +
      escapeXml(file.name).replaceAll('"', '&quot;') +
      '"' +
      (sticker ? ' sticker="true"' : '')
    const media = (source: string) => '<' + tag + ' src="' + source + '"' + attributes + '/>'
    const preview = media(path)
    return {
      preview,
      inbound:
        isImage || tag === 'audio'
          ? media('data:' + mime + ';base64,' + match[2])
          : media(addressOf() + path),
    }
  }
  const channels = new Map<string, { id: string; name: string; type: number }>([
    ['sandbox-1', { id: 'sandbox-1', name: '沙盒群', type: 0 }],
  ])
  const directByUser = new Map<string, string>()
  const members = new Set<string>()
  const sockets = new Set<SocketConn>()
  const streams = new Map<http.ServerResponse, { channel: string; pending?: string[] }>()
  function broadcast(channelId: string, event: string) {
    for (const [response, subscription] of streams) {
      if (subscription.channel && subscription.channel !== channelId) continue
      if (subscription.pending) subscription.pending.push(event)
      else response.write(event)
    }
  }
  let sn = 0
  let server: http.Server | null = null
  let satori: SatoriRoutes | undefined
  let removePage: (() => void) | undefined
  let closing = false
  let starting: Promise<{ url: string; port: number }> | undefined
  let stopping: Promise<void> | undefined

  async function browserMessage(message: SandboxMessage) {
    if (message.direction !== 'out' && !message.rich) return message
    const elements = fromSatori(message.content)
    for (const node of elements) {
      if (
        node.type === 'file' &&
        typeof node.attrs.url === 'string' &&
        node.attrs.url.startsWith('/_sandbox/assets/')
      ) {
        const asset = await history.asset(node.attrs.url)
        if (asset) node.attrs.mime = asset.mime
      }
      if (node.type === 'at') node.attrs.name ||= users.get(String(node.attrs.id))?.name
      if (node.type !== 'quote') continue
      const original = await history.get(message.channelId, String(node.attrs.id))
      if (!original) continue
      node.attrs.name = original.userName
      const preview =
        original.rich || original.direction === 'out'
          ? fromSatori(original.content)
              .map((e) =>
                e.type === 'at'
                  ? '@' +
                    (String(e.attrs.id) === selfId
                      ? selfName
                      : users.get(String(e.attrs.id))?.name || e.attrs.id)
                  : toText(e),
              )
              .join('')
          : original.content
      node.attrs.preview = preview.slice(0, 140) || '附件'
    }
    return { ...message, elements }
  }

  async function browserPage(before = '', channel = '') {
    const page = await history.page(PAGE_SIZE, before, channel)
    return { ...page, messages: await Promise.all(page.messages.map(browserMessage)) }
  }

  const thinking = new Set<string>()
  const watchers = new Map<string, { revision: string; subscribers: Set<() => void> }>()
  function changed(channel: string) {
    const watch = watchers.get(channel)
    if (!watch) return
    watch.revision = crypto.randomUUID()
    for (const wake of watch.subscribers) wake()
  }
  async function companionChannel({ role, kind }: CompanionRoom) {
    if (kind === 'group') return 'sandbox-1'
    const id = role === 'admin' ? defaultUserId : role
    return directByUser.get(id) ?? (await directChannel(await userOf(id, role === 'admin' ? defaultUserName : role))).id
  }

  const remember = async (message: SandboxMessage) => {
    const expired = await history.save(message)
    if (expired && expired !== message.channelId) changed(expired)
    changed(message.channelId)
    if (streams.size)
      broadcast(
        message.channelId,
        'data: ' + JSON.stringify(await browserMessage(message)) + '\n\n',
      )
  }

  const push = (event: Record<string, any>) => {
    const body = { sn: ++sn, timestamp: Date.now(), ...event }
    const data = frame(JSON.stringify({ op: 0, body }))
    for (const conn of sockets) {
      try {
        if (conn.authed) conn.socket.write(data)
      } catch {
        sockets.delete(conn)
      }
    }
  }

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(text)
  }

  const guild = { id: 'sandbox', name: '沙盒服务器' }
  const botUser = { id: selfId, name: selfName, is_bot: true }

  const users = new Map<string, { id: string; name: string }>()
  const userOf = async (id: string, name?: string) => {
    const uid = String(id || defaultUserId)
    const existing = users.get(uid)
    if (existing && (!name || name === existing.name)) return existing
    const user = { id: uid, name: String(name || '沙盒用户' + (users.size + 1)) }
    await history.saveUser(user)
    users.set(uid, user)
    return user
  }

  async function directChannel(user: { id: string; name: string }) {
    let id = directByUser.get(user.id)
    if (!id) {
      id = 'dm-' + user.id
      while (channels.has(id)) id = crypto.randomUUID()
      directByUser.set(user.id, id)
    }
    const channel = { id, name: '与 ' + user.name + ' 的私聊', type: 1 }
    channels.set(id, channel)
    await history.saveChannel({ ...channel, directUser: user.id })
    return channel
  }

  const apiResult = async (method: string, body: Record<string, any>) => {
    switch (method) {
      case 'message.create': {
        const channelId = String(body.channel_id || 'sandbox-1')
        const channel = channels.get(channelId) || { id: channelId, name: channelId, type: 0 }
        if (!channels.has(channelId)) {
          channels.set(channelId, channel)
          await history.saveChannel(channel)
        }
        const message: SandboxMessage = {
          id: `out-${crypto.randomUUID()}`,
          at: Date.now(),
          channelId,
          channelName: channel.name,
          kind: channel.type === 1 ? 'private' : 'group',
          userId: selfId,
          userName: selfName,
          content: await archivedBody(body),
          direction: 'out',
        }
        await remember(message)
        return [resource(message)]
      }
      case 'user.channel.create':
        return typeof body.user_id === 'string' && body.user_id
          ? directChannel(await userOf(body.user_id, undefined))
          : null
      case 'user.get':
        return String(body.user_id) === selfId
          ? botUser
          : userOf(String(body.user_id || ''), undefined)
      case 'friend.list':
        return [...users.values()]
      case 'guild.get':
        return guild
      case 'guild.list':
        return [guild]
      case 'guild.member.list':
        return [botUser, ...users.values()].map((user) => ({ user }))
      case 'channel.get': {
        const id = String(body.channel_id || 'sandbox-1')
        return channels.get(id) || { id, name: id, type: 0 }
      }
      case 'channel.list':
        return [...channels.values()]
      case 'message.get': {
        const hit = await history.get(String(body.channel_id || ''), String(body.message_id || ''))
        return hit ? resource(hit) : {}
      }
      case 'message.list': {
        const channel = String(body.channel_id || '')
        if (!channel) return { data: [] }
        const limit = Math.max(1, Math.min(MAX_MESSAGES, Math.floor(Number(body.limit)) || 20))
        const page = await history.messageList(
          channel,
          limit,
          String(body.next || ''),
          body.direction || 'before',
          body.order || 'asc',
        )
        return { ...page, data: page.data.map(resource) }
      }
      case 'message.delete':
      case 'message.update': {
        const message = await history.get(String(body.channel_id), String(body.message_id))
        if (!message) return null
        const deleted = method === 'message.delete'
        if (deleted) await history.remove(message.id)
        else {
          message.content = await archivedBody(body)
          await history.save(message)
        }
        const channel = channels.get(message.channelId)
        const result = resource(message)
        push({
          type: deleted ? 'message-deleted' : 'message-updated',
          message: result,
          channel,
          guild: channel?.type === 1 ? undefined : guild,
          user: result.user,
        })
        changed(message.channelId)
        const change = JSON.stringify({ message: await browserMessage(message), deleted })
        broadcast(message.channelId, `event: change\ndata: ${change}\n\n`)
        return deleted ? {} : result
      }
      default:
        return null
    }
  }

  function archivedBody(body: Record<string, any>) {
    if (!String(body.content ?? '').trim()) throw new RequestError(400, '消息不能为空')
    return archiveMedia(String(body.content), history.putAsset, addressOf())
  }

  function resource(message: SandboxMessage) {
    return {
      id: message.id,
      content: message.content.replace(
        /src="(\/_sandbox\/assets\/[\w-]+)"/g,
        (_, path) => 'src="' + addressOf() + path + '"',
      ),
      channel: { id: message.channelId },
      user: { id: message.userId, name: message.userName },
      created_at: message.at,
    }
  }

  const names = ['Andy', 'Bob', 'Sandy', 'Alice', 'Ben', 'Emma', 'Jack', 'Lily', 'Max', 'Zoe']
  const guestId = (name: string) => 'guest-' + name.toLowerCase()
  const roster = () => [
    users.get(defaultUserId)!,
    ...names.flatMap((name) => users.get(guestId(name)) ?? []),
  ]
  function actorOf(url: URL) {
    const id = url.searchParams.get('userId')
    if (!id || id === defaultUserId) return users.get(defaultUserId)!
    const actor = users.get(id)
    if (!actor) throw new RequestError(404, '找不到沙盒用户')
    return actor
  }

  async function selectedChannel(url: URL) {
    switch (url.searchParams.get('kind')) {
      case 'private':
        return (await directChannel(actorOf(url))).id
      case 'group':
        return 'sandbox-1'
      default:
        return ''
    }
  }

  async function submit(body: Record<string, any>) {
    const text = String(body.text ?? '').trim()
    const image = String(body.image ?? '')
    if (image && !/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+={0,2}$/i.test(image))
      throw new RequestError(400, '图片需要内联 PNG、JPEG、GIF 或 WebP')
    const files = body.files ?? []
    if (
      !Array.isArray(files) ||
      files.length > 5 ||
      files.some((f) => !f || typeof f.name !== 'string' || typeof f.data !== 'string')
    )
      throw new RequestError(400, '每次最多 5 个附件')
    const uploads = image ? [{ name: 'image', data: image }, ...files] : files
    if (
      uploads.length > 5 ||
      uploads.reduce(
        (size, f) => size + Buffer.byteLength(f.data.slice(f.data.indexOf(',') + 1), 'base64'),
        0,
      ) >
        5 * 1024 * 1024
    ) {
      throw new RequestError(400, '每次最多 5 个附件，合计不超过 5 MB')
    }
    const media: Awaited<ReturnType<typeof storeFile>>[] = []
    try {
      for (const [index, f] of uploads.entries())
        media.push(await storeFile(f, Boolean(image && index === 0 && body.sticker)))
    } catch {
      throw new RequestError(400, '无效的附件')
    }
    if (!text && !media.length) throw new RequestError(400, '消息不能为空')
    const kind = body.kind === 'private' ? 'private' : 'group'
    const id = String(body.userId || defaultUserId)
    const user = await userOf(
      id,
      id === defaultUserId ? defaultUserName : body.userName || users.get(id)?.name,
    )
    const mentions = new Map([...roster(), botUser].map((u) => [u.name, u.id]))
    let mention = false
    const spellings = [...mentions.keys()]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const pattern = new RegExp('(@(?:' + spellings.join('|') + '))(?![a-zA-Z0-9_-])', 'gu')
    const content = text
      .split(pattern)
      .map((part) => {
        const target = part.startsWith('@') && mentions.get(part.slice(1))
        if (!target) return part ? '<text>' + escapeXml(part) + '</text>' : ''
        mention = true
        return '<at id="' + escapeXml(target).replaceAll('"', '&quot;') + '"/>'
      })
      .join('')
    const channelId =
      kind === 'private' ? (await directChannel(user)).id : String(body.channelId || 'sandbox-1')
    if (kind === 'group' && channels.get(channelId)?.type === 1)
      throw new RequestError(400, '此标识用于沙盒私聊，请另选群标识')
    if (!channels.has(channelId)) {
      const channel = { id: channelId, name: channelId, type: 0 }
      channels.set(channelId, channel)
      await history.saveChannel(channel)
    }
    const quoted = body.quoteId && (await history.get(channelId, String(body.quoteId)))
    if (body.quoteId && !quoted)
      throw new RequestError(400, '引用消息不在当前会话中')
    const message: SandboxMessage = {
      id: `in-${crypto.randomUUID()}`,
      at: Date.now(),
      channelId,
      channelName: channels.get(channelId)!.name,
      kind,
      userId: user.id,
      userName: user.name,
      rich: Boolean(media.length || mention || quoted),
      content:
        media.length || mention || quoted
          ? (quoted ? '<quote id="' + quoted.id + '"/>' : '') +
            content +
            media.map((part) => part.preview).join('')
          : text,
      direction: 'in',
    }
    await remember(message)
    if (kind === 'group' && !members.has(user.id)) {
      members.add(user.id)
      push({ type: 'guild-member-added', guild, user, member: { user } })
    }
    push({
      type: 'message-created',
      message: {
        id: message.id,
        content:
          (quoted ? '<quote id="' + quoted.id + '"/>' : '') +
          content +
          media.map((part) => part.inbound).join(''),
      },
      channel: { id: channelId, type: kind === 'private' ? 1 : 0, name: message.channelName },
      guild: kind === 'private' ? undefined : guild,
      user: { id: user.id, name: user.name },
    })
    return message
  }

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(String(req.url || '/'), addressOf())
    const path = url.pathname

    if (
      req.method === 'POST' &&
      req.headers.origin &&
      req.headers.origin !== 'http://' + req.headers.host
    ) {
      return json(res, 403, { ok: false, message: '请求来源与沙盒地址不一致' })
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/_sandbox/assets/')) {
      const asset = await history.asset(path)
      if (!asset) return json(res, 404, { ok: false, message: '找不到附件' })
      let start = 0,
        end = asset.size - 1
      const range = req.headers.range
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range)
        if (match && (match[1] || match[2])) {
          start = match[1] ? Number(match[1]) : Math.max(0, asset.size - Number(match[2]))
          end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end
        } else start = asset.size
        if (start > end || start >= asset.size) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + asset.size })
          res.end()
          return
        }
      }
      res.writeHead(range ? 206 : 200, {
        'Content-Type': asset.mime,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + asset.size } : {}),
        'Content-Disposition':
          (asset.mime === 'application/octet-stream' ? 'attachment' : 'inline') +
          "; filename*=UTF-8''" +
          encodeURIComponent(asset.name),
      })
      res.end(req.method === 'HEAD' ? undefined : await history.bytes(path, start, end - start + 1))
      return
    }
    if (req.method === 'GET' && (await servePage(path, res, options.themes?.()))) return
    if (req.method === 'POST' && path === '/_sandbox/delete') {
      const body = await readBody(req)
      const channel = await selectedChannel(url)
      if (!channel || typeof body.id !== 'string' || !body.id) return json(res, 400, { ok: false })
      const result = await apiResult('message.delete', { channel_id: channel, message_id: body.id })
      return json(res, result ? 200 : 404, { ok: Boolean(result) })
    }
    if (path === '/_sandbox/users') {
      if (req.method === 'GET') return json(res, 200, roster())
      if (req.method === 'POST') {
        const available = names.filter((name) => !users.has(guestId(name)))
        if (!available.length) return json(res, 409, { message: '已添加全部 10 位用户' })
        const name = available[crypto.randomInt(available.length)]
        return json(res, 201, await userOf(guestId(name), name))
      }
    }
    if (req.method === 'GET' && path === '/_sandbox/commands') {
      const actor = actorOf(url)
      return json(
        res,
        200,
        options.commands?.({
          userId: actor.id,
          channelId: await selectedChannel(url),
          type: url.searchParams.get('kind') === 'private' ? 'private' : 'group',
        }) ?? [],
      )
    }
    if (req.method === 'GET' && path === '/_sandbox/history') {
      return json(
        res,
        200,
        await browserPage(url.searchParams.get('before') || '', await selectedChannel(url)),
      )
    }
    if (req.method === 'GET' && path === '/_sandbox/state') {
      json(res, 200, {
        ok: true,
        url: addressOf(),
        channels: [...channels.values()],
        ...(await browserPage()),
        self: botUser,
        clients: [...sockets].filter((conn) => conn.authed).length,
        user: { id: defaultUserId, name: defaultUserName },
      })
      return
    }
    if (req.method === 'GET' && path === '/_sandbox/stream') {
      const channel = await selectedChannel(url)
      if (res.destroyed) return
      const subscription = { channel, pending: [] as string[] | undefined }
      streams.set(res, subscription)
      res.once('close', () => streams.delete(res))
      try {
        const page = await browserPage('', channel)
        if (res.destroyed) return
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        })
        res.write(
          'event: snapshot\ndata: ' +
            JSON.stringify({
              url: addressOf(),
              ...page,
              self: botUser,
              user: { id: defaultUserId, name: defaultUserName },
            }) +
            '\n\n',
        )
        for (const event of subscription.pending) res.write(event)
        subscription.pending = undefined
      } catch (error) {
        streams.delete(res)
        throw error
      }
      return
    }
    if (req.method === 'POST' && path === '/_sandbox/send') {
      const body = await readBody(req, 8 * 1024 * 1024)
      const message = await submit(body)
      return json(res, 200, { ok: true, id: message.id })
    }
    if (req.method === 'POST' && path.startsWith('/v1/')) {
      if (token) {
        const auth = String(req.headers.authorization || '')
        if (auth !== `Bearer ${token}`)
          return json(res, 401, { error: { code: 401, message: 'invalid token' } })
      }
      const method = path.slice('/v1/'.length)
      const body = await readBody(
        req,
        method === 'message.create' || method === 'message.update' ? 70 * 1024 * 1024 : undefined,
      )
      const data = await apiResult(method, body)
      if (data === null)
        return json(res, 404, { error: { code: 404, message: `unknown api ${method}` } })
      return json(res, 200, { data })
    }
    json(res, 404, { ok: false, message: 'not found' })
  }

  async function listen() {
    if (!options.storage) throw Error('聊天沙盒需要启用数据库服务')
    history = await openHistory(options.storage, options.storeScope || 'sandbox', options.database)
    for (const user of await history.users()) users.set(user.id, user)
    await userOf(defaultUserId, defaultUserName)
    for (const channel of await history.channels()) {
      channels.set(channel.id, channel)
      if (channel.directUser) directByUser.set(channel.directUser, channel.id)
    }
    if (closing) throw Error('沙盒启动已取消')
    server = http.createServer((req, res) => {
      if (satori && req.url?.startsWith('/satori/v1/')) return satori.request(req, res)
      handler(req, res).catch((error) => {
        log(`沙盒请求出错：${error?.message || error}`)
        if (!res.headersSent)
          json(res, error instanceof RequestError ? error.status : 500, {
            ok: false,
            message: error instanceof RequestError ? error.message : 'internal error',
          })
        else res.end()
      })
    })
    server.on('upgrade', (req, socket: any, head) => {
      if (satori && req.url?.startsWith('/satori/v1/')) return satori.upgrade(req, socket, head)
      if (
        req.url?.split('?')[0] !== '/v1/events' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
      ) {
        socket.destroy()
        return
      }
      const key = String(req.headers['sec-websocket-key'] || '')
      if (!key) {
        socket.destroy()
        return
      }
      const accept = crypto
        .createHash('sha1')
        .update(key + WS_GUID)
        .digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      const conn: SocketConn = { socket, pending: Buffer.alloc(0), authed: !token }
      sockets.add(conn)
      socket.on('data', (chunk: Buffer) => {
        conn.pending = Buffer.concat([conn.pending, chunk])
        const { frames, rest } = decodeFrames(conn.pending)
        conn.pending = rest
        for (const item of frames) {
          if (item.opcode === 0x8) {
            sockets.delete(conn)
            socket.end()
            continue
          }
          let packet: any = null
          try {
            packet = JSON.parse(item.text)
          } catch {
            continue
          }
          if (packet.op === 3) {
            const given = String(packet.body?.token ?? '')
            if (token && given !== token) {
              const reason = Buffer.from('沙盒登录令牌不正确')
              const header = Buffer.alloc(4)
              header[0] = 0x88
              header[1] = 2 + reason.length
              header.writeUInt16BE(1008, 2)
              sockets.delete(conn)
              socket.end(Buffer.concat([header, reason]))
              return
            }
            conn.authed = true
            socket.write(
              frame(
                JSON.stringify({
                  op: 4,
                  body: {
                    logins: [
                      {
                        user: { id: selfId, name: selfName, is_bot: true },
                        platform,
                        status: 1,
                        features: sandboxFeatures,
                      },
                    ],
                  },
                }),
              ),
            )
          } else if (packet.op === 1) {
            socket.write(frame(JSON.stringify({ op: 2 })))
          }
        }
      })
      socket.on('error', () => sockets.delete(conn))
      socket.on('close', () => sockets.delete(conn))
    })
    const listener = server
    try {
      if (options.publish) {
        removePage = (await options.publish(listener)).dispose
      } else {
        const ready = once(listener, 'listening')
        listener.listen(options.port ?? 0, host)
        await ready
      }
    } catch (error) {
      server = null
      throw error
    }
    if (closing) throw Error('沙盒启动已取消')
    log(`聊天沙盒已启动：${addressOf()}`)
    return { url: addressOf(), port: boundPort() }
  }

  async function stop() {
    if (starting) await starting.catch(() => {})
    if (!server) return
    for (const conn of sockets) {
      try {
        conn.socket.destroy()
      } catch {}
    }
    sockets.clear()
    for (const watch of watchers.values()) for (const wake of watch.subscribers) wake()
    watchers.clear()
    for (const stream of streams.keys()) {
      try {
        stream.end()
      } catch {}
    }
    streams.clear()
    const current = server
    server = null
    if (removePage) {
      removePage()
      removePage = undefined
      return
    }
    current.closeAllConnections?.()
    await new Promise<void>((resolve) => current.close(() => resolve()))
  }

  return {
    async companionAsset(room: CompanionRoom, messageId: string, id: string) {
      const channel = await companionChannel(room)
      if (!channel || !messageId || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) return
      const message = await history.get(channel, messageId)
      const path = '/_sandbox/assets/' + id
      function references(nodes: ReturnType<typeof fromSatori>): boolean {
        return nodes.some(node => node.attrs.url === path || (node.children && references(node.children)))
      }
      if (!message || !(message.rich || message.direction === 'out') || !references(fromSatori(message.content))) return
      const asset = await history.asset(path)
      if (!asset) return
      return { mime: asset.mime, bytes: await history.bytes(path, 0, asset.size) }
    },
    async sendCompanion({ kind, role }: CompanionRoom, text: string, files: unknown) {
      const userId = role === 'admin' ? defaultUserId : role
      const message = await submit({ kind, userId, userName: role, text, files })
      return browserMessage(message)
    },
    setThinking(kind: string, id: string, active: boolean) {
      const channel = kind === 'private' ? directByUser.get(id) : id
      if (!channel || closing || thinking.has(channel) === active) return
      if (active) thinking.add(channel)
      else thinking.delete(channel)
      changed(channel)
    },
    async companionSnapshot(room: CompanionRoom) {
      return browserPage('', await companionChannel(room))
    },
    async companionPage(room: CompanionRoom, after: string, before: string, response: http.ServerResponse) {
      const channel = await companionChannel(room)
      const watch = watchers.get(channel) ?? { revision: crypto.randomUUID(), subscribers: new Set<() => void>() }
      watchers.set(channel, watch)
      const { subscribers } = watch
      if (!before && after === watch.revision && !closing && !response.destroyed) {
        await new Promise<void>(resolve => {
          function wake() {
            subscribers.delete(wake)
            response.off?.('close', wake)
            clearTimeout(timer)
            resolve()
          }
          const timer = setTimeout(wake, 20000)
          subscribers.add(wake)
          response.once?.('close', wake)
        })
        if (closing || response.destroyed) return { ok: false, message: '会话连接已关闭' }
        if (after === watch.revision) return { ok: true, revision: watch.revision, thinking: thinking.has(channel) }
      }
      const cursor = watch.revision
      const actorId = room.role === 'admin' ? defaultUserId : room.role
      return { ok: true, revision: cursor, actorId, thinking: thinking.has(channel), ...await browserPage(before, channel) }
    },
    prepareMedia: (content: string) =>
      archiveMedia(content, history.putAsset, addressOf(), true, options.warn),
    async readAsset(url: string, limit: number) {
      const origin = addressOf()
      if (!origin || !url.startsWith(origin + '/_sandbox/assets/')) return
      const path = url.slice(origin.length)
      if (!/^\/_sandbox\/assets\/[\w-]+$/.test(path)) return
      const asset = await history.asset(path)
      if (!asset) throw Error('沙盒附件已不存在')
      if (asset.size > limit) throw Error('沙盒附件超过读取大小限制')
      return history.bytes(path, 0, asset.size)
    },
    mountSatori(routes: SatoriRoutes) {
      if (!boundPort()) throw Error('聊天沙盒尚未启动')
      if (satori) throw Error('Satori 服务端已挂载')
      satori = routes
      return () => {
        if (satori === routes) satori = undefined
      }
    },
    get url() {
      return addressOf()
    },
    get running() {
      return Boolean(boundPort())
    },
    start() {
      if (stopping) return Promise.reject(new Error('沙盒正在停止'))
      if (starting) return starting
      if (boundPort()) return Promise.resolve({ url: addressOf(), port: boundPort() })
      closing = false
      starting = listen().finally(() => {
        starting = undefined
      })
      return starting
    },
    close() {
      if (stopping) return stopping
      closing = true
      stopping = stop().finally(() => {
        stopping = undefined
      })
      return stopping
    },
  }
}
