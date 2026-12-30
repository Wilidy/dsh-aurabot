import { beginReceipt, readReceipt } from '../../../src/core/message/receipt.ts'
import { randomUUID } from 'node:crypto'
import { messageFeedLimit, type FeedMessage } from '../../../src/types/core/feed-message.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { SendEvent } from '../../../src/core/bot/send-events.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { isHostOwner } from '../../../src/core/runtime/host-owner.ts'
import { clean, preview } from './feed-preview.ts'
import { registerFeedActions } from './feed-actions.ts'
import type { createHttp } from '../http.ts'
import { createFeedMedia, type ResolveBot } from './feed-media.ts'

// Keep bounded, redacted element trees out of the polling response.
function elementSnapshot(msg: InboundMessage) {
  let count = 128, remaining = 8192
  const visit = (nodes, depth = 0) => {
    const result = []
    for (const node of nodes || []) {
      if (!node || count-- <= 0 || depth > 8 || remaining <= 0) break
      const attrs: Record<string, string | number | boolean> = {}
      for (const k of ['id','name','type','content','text','width','height','duration','title','role','timestamp','userId','channelId']) {
        const value = node.attrs?.[k]
        if (typeof value === 'number' || typeof value === 'boolean') attrs[k] = value
        if (typeof value !== 'string' || remaining <= 0) continue
        const v = clean(value, Math.min(remaining, 2048)).replace(/(?:https?:\/\/|file:|[a-z]:\\)\S+/gi, '[地址]')
        remaining -= v.length
        attrs[k] = v
      }
      result.push({type:clean(node.type, 64), attrs, ...(node.children?.length && {children:visit(node.children, depth + 1)})})
    }
    return result
  }
  return { messageId: clean(msg.messageId, 256), elements: visit(msg.elements?.length ? msg.elements :
    [{type:'text',attrs:{content:msg.content}}]) }
}

type Account = Pick<BotLike, 'platform' | 'id' | 'selfId'>

export function createMessageFeed(ffmpegPath?: () => string) {
  let epoch = randomUUID()
  let seq = 0
  const rows: FeedMessage[] = []
  const details = new WeakMap<FeedMessage, ReturnType<typeof elementSnapshot>>()
  const media = createFeedMedia(ffmpegPath)
  const seen = new Map<string, FeedMessage>()
  const keys: string[] = []

  function record(bot: Account, msg: InboundMessage, outgoing: boolean) {
    try {
      if (isSandboxBot(bot)) return
      const room = msg.type === 'private' ? msg.userId : msg.channelId
      if (!room) return
      const identity = (id: string) => JSON.stringify(
        [bot.platform, bot.id, bot.selfId, msg.type, msg.guildId || '', room, id].map((v) => String(v).slice(0, 256)),
      )
      const key = msg.messageId && identity(msg.messageId)
      if (key && seen.has(key)) return
      const { text, parts } = preview(msg, bot.platform, node => media.add(node, bot, room, msg.type),
        id => seen.get(identity(id)))
      if (!text.trim()) return
      const row: FeedMessage = {
        seq: seq + 1, time: Date.now(), outgoing, text, ...(parts && { parts }),
        platform: clean(bot.platform, 128), botId: clean(bot.id, 256), selfId: clean(bot.selfId),
        type: msg.type, room: clean(room, 512), ...(msg.guildId && { guildId: clean(msg.guildId, 512) }),
        name: clean(msg.type === 'private' ? msg.userName : msg.channelName || msg.guildName),
        sender: outgoing ? '我' : clean(msg.memberName || msg.userName || msg.userId),
        userId: clean(outgoing ? bot.selfId : msg.userId, 512),
      }
      if (!outgoing) beginReceipt(msg, row)
      try { details.set(row, elementSnapshot(msg)) } catch {}
      rows.push(row)
      seq = row.seq
      keys.push(key)
      if (key) seen.set(key, row)
      if (rows.length > messageFeedLimit) {
        for (const part of rows.shift()?.parts || []) {
          if (typeof part !== 'string' && ['image', 'video', 'audio'].includes(part.kind)) media.remove(part.id)
        }
        const expired = keys.shift()
        if (expired) seen.delete(expired)
      }
    } catch {
    }
  }

  return {
    receive(bot: Account, msg: InboundMessage) {
      if (msg.userId !== bot.selfId) record(bot, msg, false)
    },
    sent(event: SendEvent) {
      record(event.bot, {
        type: event.type, userId: event.userId || event.target.id,
        channelId: event.channelId || event.target.id, elements: event.elements,
        messageId: event.messageId, guildId: event.guildId || event.event?.guild?.id,
      }, true)
    },
    locate(token: string, number: number) {
      if (token !== epoch || !Number.isSafeInteger(number)) return
      return rows[number - (seq - rows.length) - 1]
    },
    elements: (row: FeedMessage) => details.get(row),
    attachment: media.get,
    clear() {
      media.clear()
      rows.length = 0
      keys.length = 0
      seen.clear()
      epoch = randomUUID()
      seq = 0
    },
    read(previous: string, after: number) {
      const reset = previous !== epoch || !Number.isSafeInteger(after) || after < seq - rows.length || after > seq
      return { ok: true, epoch, seq, reset, rows: rows.slice(reset ? 0 : rows.length - (seq - after)) }
    },
  }
}

export function registerMessageFeed(
  http: ReturnType<typeof createHttp>,
  ctx,
  feed: ReturnType<typeof createMessageFeed>,
  resolve: ResolveBot = () => undefined,
  liveWork: () => any[] = () => [],
) {
  registerFeedActions(http, ctx, feed.locate, resolve)
  http.route('/panel/messages/elements', (req, res) => {
    if (!isHostOwner(ctx, req)) {
      res.statusCode = 403
      return { ok: false, message: '仅 DSH 所有者可查看消息' }
    }
    const { epoch, seq } = http.query(req)
    const row = feed.locate(epoch, Number(seq))
    const data = row && feed.elements(row)
    return data ? { ok: true, ...data, ...readReceipt(row) } : { ok: false, message: '该消息已不在实时记录中' }
  })
  http.route('/panel/messages/media', async (req, res) => {
    if (!isHostOwner(ctx, req)) return http.send(res, 403, '')
    const { id, thumb } = http.query(req)
    const asset = await feed.attachment(id, thumb === '1', resolve).catch(() => undefined)
    if (!asset || !isHostOwner(ctx, req)) return http.send(res, 404, '')
    const size = asset.bytes.length
    const range = req.headers?.range
    let start = 0, end = size - 1
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (match && (match[1] || match[2])) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
        if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
      } else start = size
      if (start > end) {
        res.setHeader('Content-Range', 'bytes */' + size)
        return http.send(res, 416, '')
      }
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    }
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Length', end - start + 1)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    http.send(res, range ? 206 : 200, req.method === 'HEAD' ? '' : asset.bytes.subarray(start, end + 1), asset.mime)
  })
  http.route('/panel/messages/work', async (req, res) => {
    if (!isHostOwner(ctx, req)) {
      res.statusCode = 403
      return { ok: false, message: '仅 DSH 所有者可控制工作' }
    }
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    let input
    try {
      input = JSON.parse((await http.readRaw(req, 4096)).toString('utf8'))
    } catch {
      return { ok: false, message: '请求无效' }
    }
    if (!isHostOwner(ctx, req) || !['stop', 'pause'].includes(input?.action))
      return { ok: false, message: '工作操作无效' }
    const fields = ['id', 'platform', 'botId', 'selfId', 'type', 'room', 'started']
    const item = liveWork().find((t) => fields.every((k) => t[k] === input[k]))
    return item?.control(input.action === 'pause')
      ? {
          ok: true,
          message: input.action === 'pause' ? '已请求暂停，进度保留' : '已请求停止，已执行的操作不会自动撤销',
        }
      : { ok: false, message: '工作已结束或账号已变化' }
  })
  http.route('/panel/messages', (req, res) => {
    if (!isHostOwner(ctx, req)) {
      res.statusCode = 403
      return { ok: false, code: 'PANEL_OWNER', message: '仅 DSH 所有者可查看消息' }
    }
    const { epoch, after } = http.query(req)
    const result = feed.read(epoch, Number(after))
    const work = liveWork().map(({ control, ...item }) => item)
    return work.length ? { ...result, work } : result
  })
}
