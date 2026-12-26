import type { CompanionRoom } from './protocol.ts'
import http from 'node:http'
import crypto from 'node:crypto'
import { openHistory, PAGE_SIZE } from './history.ts'
import { mediaType } from './media.ts'
import { toText } from '../../../src/core/message/element/element.ts'
import { fromSatori } from '../../../src/core/message/satori/satori.ts'
import type { SandboxMessage } from './protocol.ts'
import { type SandboxServerOptions, type SocketConn, escapeXml, frame } from './server-protocol.ts'

export function createSandboxState(options: SandboxServerOptions) {
  const runtime = {
    history: undefined as Awaited<ReturnType<typeof openHistory>> | undefined,
    server: null as http.Server | null,
    closing: false,
  }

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
    const address = runtime.server?.address()
    return !runtime.closing && address && typeof address === 'object' ? address.port : 0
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

  const storeFile = async (file: { data: string; name: string }, sticker = false) => {
    const match = /^data:([\w.+-]+\/[\w.+-]+)?;base64,([a-z\d+/]*={0,2})$/i.exec(file.data)
    if (!match || !file.name || file.name.length > 255) throw Error('无效的附件')
    const bytes = Buffer.from(match[2], 'base64')
    const mime = mediaType(bytes, match[1])
    const path = await runtime.history.putAsset(bytes, mime, file.name)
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
  async function browserMessage(message: SandboxMessage) {
    if (message.direction !== 'out' && !message.rich) return message
    const elements = fromSatori(message.content)
    for (const node of elements) {
      if (
        node.type === 'file' &&
        typeof node.attrs.url === 'string' &&
        node.attrs.url.startsWith('/_sandbox/assets/')
      ) {
        const asset = await runtime.history.asset(node.attrs.url)
        if (asset) node.attrs.mime = asset.mime
      }
      if (node.type === 'at') node.attrs.name ||= users.get(String(node.attrs.id))?.name
      if (node.type !== 'quote') continue
      const original = await runtime.history.get(message.channelId, String(node.attrs.id))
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
    const page = await runtime.history.page(PAGE_SIZE, before, channel)
    return { ...page, messages: await Promise.all(page.messages.map(browserMessage)) }
  }

  const thinking = new Set<string>()
  const deliveries = new Map<string, number>()
  const watchers = new Map<string, { revision: string; epoch?: string; subscribers: Set<() => void> }>()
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
    const expired = await runtime.history.save(message)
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
    await runtime.history.saveUser(user)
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
    await runtime.history.saveChannel({ ...channel, directUser: user.id })
    return channel
  }

  return {
    options, runtime, host, boundPort, addressOf, token, selfId, selfName, platform, defaultUserId,
    defaultUserName, log, storeFile, channels, directByUser, members, sockets, streams, broadcast,
    browserMessage, browserPage, thinking, deliveries, watchers, changed, companionChannel, remember,
    push, json, guild, botUser, users, userOf, directChannel,
  }
}

export type SandboxState = ReturnType<typeof createSandboxState>
