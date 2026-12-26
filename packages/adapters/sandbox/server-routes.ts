import http from 'node:http'
import crypto from 'node:crypto'
import { archiveMedia } from './media.ts'
import { servePage } from './page.ts'
import type { SandboxMessage } from './protocol.ts'
import { MAX_MESSAGES, escapeXml, RequestError, readBody } from './server-protocol.ts'
import type { SandboxState } from './server-state.ts'

export function createSandboxRoutes(context: SandboxState) {
  const {
    options, runtime, addressOf, token, selfId, selfName, defaultUserId, defaultUserName, storeFile,
    channels, members, sockets, streams, broadcast, browserMessage, browserPage, changed, remember,
    push, json, guild, botUser, users, userOf, directChannel,
  } = context

  const apiResult = async (method: string, body: Record<string, any>) => {
    switch (method) {
      case 'message.create': {
        const channelId = String(body.channel_id || 'sandbox-1')
        const channel = channels.get(channelId) || { id: channelId, name: channelId, type: 0 }
        if (!channels.has(channelId)) {
          channels.set(channelId, channel)
          await runtime.history.saveChannel(channel)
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
        const hit = await runtime.history.get(String(body.channel_id || ''), String(body.message_id || ''))
        return hit ? resource(hit) : {}
      }
      case 'message.list': {
        const channel = String(body.channel_id || '')
        if (!channel) return { data: [] }
        const limit = Math.max(1, Math.min(MAX_MESSAGES, Math.floor(Number(body.limit)) || 20))
        const page = await runtime.history.messageList(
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
        const message = await runtime.history.get(String(body.channel_id), String(body.message_id))
        if (!message) return null
        const deleted = method === 'message.delete'
        if (deleted) await runtime.history.remove(message.id)
        else {
          message.content = await archivedBody(body)
          await runtime.history.save(message)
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
    return archiveMedia(String(body.content), runtime.history.putAsset, addressOf())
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
      await runtime.history.saveChannel(channel)
    }
    const quoted = body.quoteId && (await runtime.history.get(channelId, String(body.quoteId)))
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
      const asset = await runtime.history.asset(path)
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
      res.end(req.method === 'HEAD' ? undefined : await runtime.history.bytes(path, start, end - start + 1))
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

  return { submit, handler }
}
