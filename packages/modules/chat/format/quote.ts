import { fetchedQuotes, withinQuoteBudget } from '../../../../src/core/pipeline/quote-fetch.ts'
import { parseInbound } from '../events/parse.ts'
import { roomOf, targetForAccount } from '../../../../src/core/bot/room.ts'
import type { Target } from '../../../../src/types/core/target.ts'
import { QUOTE_FORWARD_MAX_CHARS } from '../context/context.ts'

type SourceLookup = (request: {
  target: Target
  selfId: string
  messageId: string
}) => { text: string; at: number } | undefined

export function createQuoteResolver({
  currentMedia,
  bot,
  log,
  selfId,
  faceName,
  historyVisible,
  excluded = (_chatId: string, _id: string) => false,
  imagesOf,
  quoteSource = undefined as SourceLookup | undefined,
}) {
  const QUOTE_CACHE_MAX = 200
  const usable = (el) =>
    [el?.attrs?.url, el?.attrs?.file].some(
      (x) =>
        typeof x === 'string' &&
        (/^https?:\/\//i.test(x) ||
          /^data:image\/[\w.+-]+;base64,/i.test(x) ||
          x.startsWith('base64://') ||
          x.startsWith('file://') ||
          /^[a-zA-Z]:[\\/]/.test(x)),
    )
  const needsHistory = (parsed) => [...parsed.images, ...parsed.stickers].some((el) => !usable(el))

  async function fromHistory(account, room, id, current, channelId) {
    const attempts = /^-?\d+$/.test(id) ? [{ next: id, limit: 5 }, { limit: 30 }] : [{ limit: 30 }]
    const deadline = Date.now() + 750
    for (const query of attempts) {
      if (!current()) return null
      try {
        const list = await withinQuoteBudget(
          () => account.getMessageList(channelId || room.id, {
            address: !channelId && room.kind === 'private' ? 'user' : 'channel',
            channelType: room.kind,
            ...query,
          }),
          deadline - Date.now(),
        )
        if (!Array.isArray(list)) return null
        const hit = list.find(
          (m) =>
            String(m?.id ?? '') === id &&
            (!channelId || !m.channelId || String(m.channelId) === channelId) &&
            (!m.channelType || m.channelType === room.kind),
        )
        if (hit) return hit
      } catch (error) {
        log.debug(`引用消息历史也拉不到（${id}）：`, error.message)
      }
    }
    return null
  }

  const parse = (account, room, message) =>
    parseInbound(
      {
        bot: { platform: account.platform, id: account.id, selfId: account.selfId },
        type: room.kind,
        channelId: room.id,
        userId: String(message.userId ?? ''),
        userName: message.userName,
        elements: message.elements || [],
      },
      faceName,
    )

  async function quotedInfo(replyId, ctx = null) {
    const id = String(replyId || '')
    const quoteCache = currentMedia()?.quotes
    if (!id || !quoteCache) return null
    const chatId = ctx?.chatId || ''
    const room = roomOf(chatId)
    if (!room || excluded(chatId, id) || ctx?.quoteDeleted || (ctx?.quote?.id === id && ctx.quote.deletedAt)) return null
    const key = `${chatId}|${id}`
    if (quoteCache.has(key)) {
      const cached = quoteCache.get(key)
      if (cached.deleted || !historyVisible(chatId, cached.uid, cached.time)) return null
      cached.at = Date.now()
      quoteCache.delete(key)
      quoteCache.set(key, cached)
      return cached
    }
    const current = () => !excluded(chatId, id) && currentMedia()?.quotes === quoteCache
    const out = {
      ok: false,
      who: '',
      uid: '',
      text: '',
      source: '',
      images: [],
      stickers: [],
      records: 0,
      isBot: false,
      at: 0,
      chatId,
      messageId: id,
      time: 0,
    }
    const account = bot()
    try {
      if (!account) throw new Error('没有可用的 bot')
      const channelId = ctx?.channelId || room.id
      const cached = ctx?.quote?.id === id && ctx.quote.channelId === channelId ? ctx.quote : null
      if (cached?.createdAt && !historyVisible(chatId, cached.userId, cached.createdAt)) return null
      const local = cached?.content?.trim()
        ? { ...cached, elements: [{ type: 'text', attrs: { content: cached.content } }] }
        : null
      const needsMedia = cached?.incomplete ||
        /\[(?:图片|表情|动画表情|语音|视频|文件|合并转发|转发消息)\]|<(?:img|image|sticker|forward|video|voice)\b/i.test(cached?.content || '')
      const fetched = fetchedQuotes.get(cached)
      let message = fetched === undefined && local?.userId && !needsMedia ? local : fetched
      if (message === undefined) {
        try {
          message = await withinQuoteBudget(() => account.getMessage(channelId, id))
        } catch (error) {
          log.debug(`引用原消息没拉到（${id}）：`, error.message)
        }
      }
      if (!current()) return null
      let checkedHistory = false
      if (
        !message ||
        String(message.id ?? '') !== id ||
        (!message.content?.trim() && !message.elements?.length) ||
        (needsMedia && !message.elements?.some((el) => el.type !== 'text')) ||
        message.elements?.some((el) => el.type === 'forward' && !el.children?.length)
      ) {
        checkedHistory = true
        const hit = await fromHistory(account, room, id, current, ctx?.channelId)
        if (hit) message = hit
        else if (String(message?.id ?? '') !== id || (local && !message.content && !message.elements?.length))
          message = local
      }
      if (
        !current() ||
        (message?.channelId && ctx?.channelId && String(message.channelId) !== channelId) ||
        (message?.channelType && message.channelType !== room.kind)
      )
        return null
      const target = targetForAccount(chatId, account)
      if (
        target &&
        account.selfId &&
        (!message?.userId || String(message.userId) === String(account.selfId))
      ) {
        try {
          const source = quoteSource?.({ target, selfId: String(account.selfId), messageId: id })
          if (
            typeof source?.text === 'string' &&
            Number.isFinite(source.at) &&
            source.at > 0 &&
            historyVisible(chatId, account.selfId, source.at)
          ) {
            out.source = source.text.slice(0, 4096)
            message ??= {
              id,
              channelId,
              createdAt: source.at,
              userId: account.selfId,
              userName: account.name,
            }
          }
        } catch (error) {
          log.debug('读取引用消息的来源失败：', error.message)
        }
      }
      const disk = currentMedia()?.assets?.list(chatId, id)?.filter(r => r.kind === 'image' &&
        (!message?.userId || r.uid === String(message.userId)) && historyVisible(chatId, r.uid, r.at))
      if (!message && disk?.length) {
        message = { id, channelId, userId: disk[0].uid, createdAt: disk[0].at, content: '[图片]' }
      }
      if (!message) return null
      out.time = Number(message.createdAt) || 0
      out.uid = String(message.userId ?? '')
      if (out.time && !historyVisible(chatId, out.uid, out.time)) return null
      out.who = String(message.userName || out.uid || '某人')
      let parsed = parse(account, room, message)
      if (!checkedHistory && needsHistory(parsed)) {
        const hit = await fromHistory(account, room, id, current, ctx?.channelId)
        if (!current()) return null
        if (hit) {
          out.time ||= Number(hit.createdAt) || 0
          const again = parse(account, room, hit)
          if (!needsHistory(again)) parsed = again
          else {
            parsed.images = [...parsed.images, ...again.images]
            parsed.stickers = [...parsed.stickers, ...again.stickers]
          }
        }
      }
      const forwarded = (message.elements || []).some(
        (el) => el.type === 'forward' && el.children?.length,
      )
      out.text = String(parsed.text || message.content || '')
        .trim()
        .slice(0, forwarded ? QUOTE_FORWARD_MAX_CHARS : 300)
      if (disk?.length && !parsed.images.length && !parsed.stickers.length) {
        parsed.images = disk.map(row => ({ type: 'image', attrs: { assetId: row.id } }))
      }
      out.images = parsed.images
      out.stickers = parsed.stickers
      out.records = parsed.records.length
      out.isBot = out.uid === String(selfId() || account.selfId)
      out.ok = true
      out.at = Date.now()
    } catch (error) {
      log.debug(`引用消息没拉到（${id}）：`, error.message)
    }
    if (
      currentMedia()?.quotes !== quoteCache ||
      quoteCache.get(key)?.deleted ||
      !historyVisible(chatId, out.uid, out.time)
    )
      return null
    if (quoteCache.size >= QUOTE_CACHE_MAX) quoteCache.delete(quoteCache.keys().next().value)
    quoteCache.set(key, out)
    return out
  }

  async function quoteImages(q, take = 2) {
    if (!q?.ok || take <= 0) return []
    const segs = [...q.images, ...q.stickers].slice(0, take)
    if (!segs.length) return []
    const got = await imagesOf({ stickers: [], images: segs, chatId: q.chatId, messageId: q.messageId, media: q.stickers.length ? undefined : segs })
    return got.map((x, i) => ({
      type: 'image',
      data: x.data,
      mediaType: x.mediaType,
      name: `quote-${q.uid || 'x'}-${i + 1}`,
    }))
  }

  function recall(chatId: string, messageId: string) {
    const quoteCache = currentMedia()?.quotes
    if (!quoteCache) return
    if (quoteCache.size >= QUOTE_CACHE_MAX) quoteCache.delete(quoteCache.keys().next().value)
    quoteCache.set(chatId + '|' + messageId, { deleted: true })
  }
  return { recall, info: quotedInfo, images: quoteImages }
}
