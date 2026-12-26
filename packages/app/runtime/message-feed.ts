import { randomUUID } from 'node:crypto'
import { messageFeedLimit, type FeedAttachment, type FeedMessage } from '../../../src/types/core/feed-message.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { Element } from '../../../src/types/core/element.ts'
import type { SendEvent } from '../../../src/core/bot/send-events.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { isHostOwner } from '../../../src/core/runtime/host-owner.ts'
import { redact } from '../../../src/core/support/log/redact.ts'
import type { createHttp } from '../http.ts'
import { createFeedMedia, type ResolveBot } from './feed-media.ts'

const labels = new Map(Object.entries({
  image: '图片', img: '图片', audio: '语音', voice: '语音', video: '视频',
  record: '语音', mface: '表情包', json: '卡片', xml: '卡片',
  file: '文件', face: '表情', sticker: '表情包', quote: '引用', forward: '合并转发',
}))

function clean(value: string, size = 120) {
  const text = redact(String(value || '').slice(0, size + 256))
    .replace(/AB-[a-f0-9]{20}/gi, '***')
    .replace(/(?:data:[^,\s]*;base64,|base64:\/\/)\S*/gi, '[附件]')
  return text.length > size ? text.slice(0, size) + '…' : text
}

function preview(msg: InboundMessage, attach: (node: Element) => FeedAttachment | undefined) {
  if (!msg.elements?.length) return { text: clean(msg.content, 1024), parts: undefined }
  const parts: (string | FeedAttachment)[] = []
  let text = '', buffered = ''
  let budget = 96, count = 0
  function flush() {
    if (buffered) {
      const value = clean(buffered, Math.max(0, 1024 - text.length))
      parts.push(value)
      text += value
      buffered = ''
    }
  }
  function visit(nodes: Element[], depth: number) {
    for (const node of nodes) {
      if (--budget < 0 || text.length + buffered.length > 1024) return
      const attachment = count < 12 ? attach(node) : undefined
      const label = attachment ? { image: '图片', audio: '语音', video: '视频' }[attachment.kind] : labels.get(node.type)
      if (label) {
        const space = (buffered || text) && !/[\s\]]$/.test(buffered || text) ? ' ' : ''
        const token = space + '[' + label + ']'
        if (attachment) {
          flush()
          parts.push(attachment)
          text += token
          count++
        } else buffered += token
      } else if (node.type === 'text') buffered += String(node.attrs.content ?? '').slice(0, 1280)
      else if (node.type === 'at') buffered += '@' + clean(node.attrs.name || node.attrs.id || '全体成员') + ' '
      else if (node.type === 'br') buffered += '\n'
      else if (node.children?.length && depth < 6) visit(node.children, depth + 1)
      else buffered += '[消息]'
    }
  }
  visit(msg.elements, 0)
  flush()
  if (budget < 0) {
    parts.push('…')
    text += '…'
  }
  return { text, parts: count ? parts : undefined }
}

type Account = Pick<BotLike, 'platform' | 'id' | 'selfId'>

export function createMessageFeed(ffmpegPath?: () => string) {
  let epoch = randomUUID()
  let seq = 0
  const rows: FeedMessage[] = []
  const media = createFeedMedia(ffmpegPath)
  const seen = new Set<string>()
  const keys: string[] = []

  function record(bot: Account, msg: InboundMessage, outgoing: boolean) {
    try {
      if (isSandboxBot(bot)) return
      const room = msg.type === 'private' ? msg.userId : msg.channelId
      if (!room) return
      const key = msg.messageId && JSON.stringify(
        [bot.platform, bot.id, bot.selfId, msg.type, room, msg.messageId].map((v) => String(v).slice(0, 256)),
      )
      if (key && seen.has(key)) return
      const { text, parts } = preview(msg, node => media.add(node, bot, room, msg.type))
      if (!text.trim()) return
      const row: FeedMessage = {
        seq: seq + 1, time: Date.now(), outgoing, text, ...(parts && { parts }),
        platform: clean(bot.platform), botId: clean(bot.id), selfId: clean(bot.selfId),
        type: msg.type, room: clean(room),
        name: clean(msg.type === 'private' ? msg.userName : msg.channelName || msg.guildName),
        sender: outgoing ? '我' : clean(msg.memberName || msg.userName || msg.userId),
        userId: clean(outgoing ? bot.selfId : msg.userId),
      }
      rows.push(row)
      seq = row.seq
      keys.push(key)
      if (key) seen.add(key)
      if (rows.length > messageFeedLimit) {
        for (const part of rows.shift()?.parts || []) if (typeof part !== 'string') media.remove(part.id)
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
        messageId: event.messageId,
      }, true)
    },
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

export function registerMessageFeed(http: ReturnType<typeof createHttp>, ctx, feed: ReturnType<typeof createMessageFeed>, resolve: ResolveBot = () => undefined) {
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
  http.route('/panel/messages', (req, res) => {
    if (!isHostOwner(ctx, req)) {
      res.statusCode = 403
      return { ok: false, code: 'PANEL_OWNER', message: '仅 DSH 所有者可查看消息' }
    }
    const { epoch, after } = http.query(req)
    return feed.read(epoch, Number(after))
  })
}
