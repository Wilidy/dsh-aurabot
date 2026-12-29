import { emitAdapterMessage } from '../../../../src/core/message/satori/event.ts'
import { pollDelay, retryNotice, waitForPoll } from '../../heartbeat.ts'
import { Schema } from '../../../../src/core/config/shape/schema.ts'
import { h } from '../../../../src/core/message/element/element.ts'
import { MessagingBot, fallback, mediaBlob } from '../../messaging.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'

import type { Capability, Message, MessageQuery } from '../../../../src/types/adapter/bot.ts'
import { unreadDirectMessages } from './dm.ts'
import type { biliNative } from '../../../modules/bilibili/native.ts'
import type { BilibiliProvider } from '../../../modules/bilibili/service.ts'
import { commentChannel, parseResponse, videoChannel } from './comments.ts'

export const name = 'adapter-bilibili'
export const usage = '在控制台扫码登录哔哩哔哩账号，再设置消息和评论通知的轮询间隔。'
export const inject = ['bilibili']
export const kind = 'adapter'
export const reusable = true
export const reloadOnConfig = true
export const config = Schema.object({
  selfId: Schema.string().hidden().description('扫码登录的 UID'),
  pollInterval: Schema.number().min(1000).max(60000).default(3000),
  commentPollInterval: Schema.number()
    .min(10)
    .max(300)
    .default(30)
    .description('视频评论通知轮询间隔（秒）'),
  requestTimeout: Schema.number().min(3000).max(30000).default(10000),
  maxCacheSize: Schema.natural().min(100).max(10000).default(1000),
  ignoreOfflineMessages: Schema.boolean().default(true),
  nestedblocked: Schema.object({
    blockedUids: Schema.array(
      Schema.object({ name: Schema.string(), uid: Schema.string() }),
    ).default([]),
  }).description('私信屏蔽名单'),
  pollFailureThreshold: Schema.natural().min(1).default(10).description('连续失败后至少等待四倍轮询间隔'),
  pollAutoShutdownThreshold: Schema.natural().min(1).default(30).description('连续失败达到此次数后停止常规轮询，保留低频恢复探测'),
})

function privateUid(target: string) {
  const id = target.replace(/^private:/, '')
  if (!/^\d+$/.test(id)) throw Error('哔哩哔哩私信需要用户 UID')
  return id
}

function directMessage(row, partner: string): Message | undefined {
  let body
  try {
    body = typeof row.content === 'string' ? parseResponse(row.content) : row.content
  } catch {
    return
  }
  const type = Number(row.msg_type)
  if (!body || type === 5 || row.msg_status === 1) return
  const text = typeof body === 'string' ? body : (body.content ?? body.title ?? body.text)
  if (type === 2 && !body.url) return
  const content =
    typeof text === 'string' ? text : type === 2 ? '' : '[哔哩哔哩消息类型 ' + type + ']'
  return {
    channelId: partner,
    id: String(row.msg_key),
    userId: String(row.sender_uid),
    content,
    elements: type === 2 ? [h.image(body.url)] : [h.text(content)],
    createdAt: row.timestamp * 1000,
  }
}

class BilibiliBot extends MessagingBot {
  supports(cap: Capability, type?: 'private' | 'group' | 'channel') {
    if (type === 'channel') return cap === 'text' || cap === 'quote'
    return super.supports(cap)
  }
  history: (id: string, query: MessageQuery) => Promise<Message[]>
  async getMessageList(channel: string, query: MessageQuery = {}) {
    if (videoChannel(channel)) return super.getMessageList(channel, query)
    return this.history(privateUid(channel), query)
  }
  native: ReturnType<typeof biliNative>
  recall: (id: string, messageId: string) => Promise<unknown>
  dm = new Map<string, import('../../../../src/types/adapter/bot.ts').Message>()
  async internal<T>(action: string, params = {}): Promise<T> {
    return this.native(action, params)
  }
  async getUser(id: string) {
    const uid = privateUid(id)
    const info = await this.internal<any>('getUserInfo', { uid })
    if (!info) throw Error('未找到哔哩哔哩用户')
    return { id: uid, name: info.name ?? info.uname, avatar: info.face }
  }
  async createDirectChannel(id: string) {
    return { id: privateUid(id), type: 'direct' as const }
  }
  async deleteMessage(channel: string, messageId: string | readonly string[]) {
    const id = privateUid(channel)
    for (const mid of Array.isArray(messageId) ? messageId : [messageId]) await this.recall(id, mid)
  }
  commentMessage?: ReturnType<typeof commentChannel>['message']
  async getMessage(channel: string, rpid: string) {
    const message =
      this.commentMessage?.(channel, rpid) ||
      this.dm.get(channel.replace(/^private:/, '') + '/' + rpid)
    if (message) return message
    if (!videoChannel(channel)) {
      const found = (await this.getMessageList(channel, { limit: 100 })).find(
        (row) => row.id === rpid,
      )
      if (found) return found
      throw Error('最近一页私信中没有此消息')
    }
    return super.getMessage(channel, rpid)
  }
  async getChannel(channel: string) {
    if (videoChannel(channel)) return { id: channel, type: 'text' as const }
    return { id: channel, type: 'direct' as const, raw: { recipient: { id: privateUid(channel) } } }
  }
}

export async function apply(ctx: PluginContext, cfg) {
  if (!cfg.selfId) return
  const stop = new AbortController()
  ctx.on('dispose', () => stop.abort())
  await ctx.adapter(
    {
      name,
      platform: 'bilibili',
      events: ['message-created'],
      async connect(_, runtime) {
        const adapterSignal = runtime.signal
          ? AbortSignal.any([stop.signal, runtime.signal])
          : stop.signal
        const provider = ctx.require<BilibiliProvider>('bilibili')
        const account = await provider.connect(
          String(cfg.selfId),
          adapterSignal,
          cfg.requestTimeout,
        )
        const { uid, deadline, signal } = account
        signal.throwIfAborted()
        const comments = commentChannel({
          file: ctx.dataDir('adapter', name, uid + '.comments.sqlite'),
          uid,
          api: account.comments,
          runtime,
          signal,
          ignoreOffline: cfg.ignoreOfflineMessages,
          interval: (cfg.commentPollInterval || 30) * 1000,
        })
        const bot = new BilibiliBot(
          'bilibili',
          ctx.instanceId,
          uid,
          account.name,
          ['text', 'image'],
          async (target, direct, elements, options) => {
            if (!direct && videoChannel(target))
              return comments.send(target, elements, options?.replyTo)
            const id = privateUid(target)
            let text = '',
              last: string | undefined
            async function flush() {
              if (text) {
                last = await account.messages.sendText(id, text)
                text = ''
              }
            }
            for (const e of elements) {
              if (e.type !== 'image' && e.type !== 'img') {
                text += fallback(e)
                continue
              }
              await flush()
              const src = String(e.attrs.url || e.attrs.src || e.attrs.file || '')
              const blob = await mediaBlob(src, deadline())
              last = await account.messages.sendImage(id, blob)
            }
            await flush()
            return { id: last }
          },
        )
        signal.addEventListener(
          'abort',
          () => {
            bot.status = 'offline'
            if (!adapterSignal.aborted)
              runtime.statusChanged?.('哔哩哔哩账号已断开，请重新登录并重连')
          },
          { once: true },
        )
        bot.history = async (id, query) => {
          const page = await account.messages.history(id, query)
          const rows: Message[] = []
          for (const row of page.messages || []) {
            const sender = String(row.sender_uid),
              receiver = String(row.receiver_id)
            if (!((sender === id && receiver === uid) || (sender === uid && receiver === id)))
              continue
            const msg = directMessage(row, id)
            if (msg) rows.push(msg)
          }
          return rows.sort((a, b) =>
            query.order === 'asc' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt,
          )
        }
        bot.commentMessage = comments.message
        bot.recall = account.messages.recall
        let feeds: AbortController
        const control = {
          startPolling(interval = (cfg.commentPollInterval || 30) * 1000) {
            if ((feeds && !feeds.signal.aborted) || signal.aborted) return
            feeds = new AbortController()
            const active = AbortSignal.any([feeds.signal, signal])
            for (const feed of ['at', 'reply'] as const)
              void comments.poll(feed, active, Math.max(1000, interval))
          },
          stopPolling() {
            feeds?.abort()
          },
          isPollingActive() {
            return !!feeds && !feeds.signal.aborted && !signal.aborted
          },
          async sendComment(channel, content, target, mentions = []) {
            return (
              await comments.send(
                channel,
                [h.text(content)],
                String(target?.rpid || target?.parent || ''),
                mentions,
              )
            ).id
          },
        }
        bot.native = account.native({
          runtime,
          comments: control,
          dataDir: ctx.dataDir('adapter', name),
        })
        const started = Date.now()
        let since = cfg.ignoreOfflineMessages ? started * 1000 : 0
        const readThrough = new Map<string, bigint>()
        const seen = new Set<string>()
        const blocked = new Set(
          (cfg.nestedblocked?.blockedUids || []).map((row) => String(row.uid)),
        )
        async function poll() {
          let failures = 0
          let lastReason = ''
          function recovered() {
            if (bot.status === 'online') return
            bot.status = 'online'
            runtime.statusChanged?.()
          }
          while (!signal.aborted) {
            let wait = cfg.pollInterval
            try {
              const sessions = await account.messages.newSessions(since)
              signal.throwIfAborted()
              const rows = [...(sessions.session_list || [])]
              let pageOfSessions = sessions
              let boundary = Number.POSITIVE_INFINITY
              while (pageOfSessions.has_more && rows.length) {
                const oldest = Number(rows.at(-1).session_ts)
                if (!oldest || oldest <= since || oldest >= boundary) break
                boundary = oldest
                pageOfSessions = await account.messages.olderSessions(oldest)
                const older = (pageOfSessions.session_list || []).filter(
                  (row) => row.session_ts > since && row.session_ts < oldest,
                )
                if (!older.length) break
                rows.push(...older)
              }
              let next = since
              for (const s of rows.reverse()) {
                next = Math.max(next, Number(s.session_ts) || 0)
                const partner = String(s.talker_id)
                if (s.session_type !== 1 || blocked.has('*') || blocked.has(partner)) continue
                const newest = BigInt(s.max_seqno || 0)
                const cursor = readThrough.get(partner) ?? 0n
                if (newest <= cursor) continue
                const pending = await unreadDirectMessages(
                  s,
                  cursor,
                  Math.floor(started / 1000),
                  cfg.ignoreOfflineMessages,
                  (before) =>
                    account.messages.history(partner, { next: String(before), limit: 20 }),
                )
                signal.throwIfAborted()
                if (pending.length) recovered()
                for (const m of pending) {
                  const key = String(m.msg_key),
                    time = m.timestamp * 1000
                  if (
                    seen.has(key) ||
                    String(m.sender_uid) !== String(s.talker_id) ||
                    String(m.receiver_id) !== uid ||
                    (m.msg_status === 1 && Number(m.msg_type) !== 5)
                  )
                    continue
                  seen.add(key)
                  if (seen.size > cfg.maxCacheSize) seen.delete(seen.values().next().value!)
                  if (Number(m.msg_type) === 5) {
                    const removed = String(m.content).replace(/^"|"$/g, '')
                    bot.dm.delete(partner + '/' + removed)
                    runtime.emitEvent?.('message-deleted', {
                      channel: { id: partner, type: 1 },
                      user: { id: String(m.sender_uid) },
                      timestamp: time,
                      message: { id: removed },
                      raw: m,
                    })
                    continue
                  }
                  const message = directMessage(m, partner)
                  if (!message) continue
                  const { elements } = message
                  bot.dm.set(partner + '/' + key, message)
                  if (bot.dm.size > cfg.maxCacheSize) bot.dm.delete(bot.dm.keys().next().value!)
                  emitAdapterMessage(runtime, {
                    type: 'private',
                    channelId: String(s.talker_id),
                    userId: String(m.sender_uid),
                    messageId: key,
                    timestamp: time,
                    elements,
                    raw: m,
                  })
                }
                readThrough.delete(partner)
                readThrough.set(partner, newest)
                if (readThrough.size > cfg.maxCacheSize)
                  readThrough.delete(readThrough.keys().next().value!)
              }
              signal.throwIfAborted()
              since = next
              recovered()
              failures = 0
              lastReason = ''
            } catch (error) {
              if (signal.aborted) return
              failures++
              const probing = failures >= cfg.pollAutoShutdownThreshold
              const minimum = cfg.pollInterval * (failures >= cfg.pollFailureThreshold ? 4 : 1)
              wait = pollDelay(failures, {
                interval: minimum,
                slow: probing,
                retryAfter: error?.retryAfter,
              })
              const changed = bot.status !== 'offline'
              bot.status = 'offline'
              const reason = retryNotice(probing ? '哔哩哔哩私信正在等待恢复' : '哔哩哔哩私信轮询失败', wait)
              if (changed || lastReason !== reason) runtime.statusChanged?.(reason)
              lastReason = reason
            }
            await waitForPoll(wait, signal)
          }
        }
        control.startPolling()
        void poll()
        return bot
      },
      async disconnect(bot) {
        stop.abort()
        ;(bot as MessagingBot).status = 'offline'
      },
    },
    cfg,
  )
}
