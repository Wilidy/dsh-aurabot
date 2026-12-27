import { cleanOutboundSegments, capOutboundSegments, stripAcpLeak } from '../../../../src/chat/reply/index.ts'
import { activeCapture, failStore } from '../context/context.ts'
import { roomOf } from '../../../../src/core/bot/room.ts'
import { acknowledged, captureSentContent, withSendTarget } from '../../../../src/core/bot/send-events.ts'
import { isDefiniteFailure } from '../../../../src/core/bot/delivery.ts'

type SendSegmentsOptions = Record<string, any>

export function createTransport({
  botOf, outputScope, deps, hooks, isDisposed, log, groupChatAllowed, wantsOutbound,
  passOutbound, getConfig, cleaningFor, settleOutbound, pnow, sentIds, bump, noteProactive,
  outbox,
}) {
  function targetOf(chatId) {
    const room = roomOf(chatId)
    return room ? { kind: room.kind, id: room.id } : null
  }

  const text = (content) => ({ type: 'text', attrs: { content: String(content ?? '') } })
  const partText = (part) => String(part?.attrs?.content ?? '')
  const textOf = (parts) =>
    parts
      .filter((part) => part.type === 'text')
      .map(partText)
      .join('')

  function transmit(tgt, message, timeoutMs, sourceUserId?: string, replyTo?: string, selfId?: string) {
    const bot = botOf()
    if (!bot)
      throw Object.assign(new Error('机器人不在线'), {
        code: 'AURABOT_DELIVERY',
        outcome: 'rejected',
      })
    const turnSignal = outputScope?.getStore()?.replyToken?.delivery?.signal
    const signal =
      turnSignal && deps.signal
        ? AbortSignal.any([turnSignal, deps.signal])
        : turnSignal || deps.signal
    signal?.throwIfAborted()
    const options = { timeoutMs, sourceUserId, ...(replyTo && { replyTo }), signal }
    const target = { platform: bot.platform, botId: bot.id, type: tgt.kind, id: tgt.id }
    const send = () => {
      if (selfId && (botOf() !== bot || bot.selfId !== selfId || bot.status !== 'online'))
        throw Object.assign(new Error('原发送账号已离线或切换'), {
          code: 'AURABOT_DELIVERY', outcome: 'rejected', transport: true,
        })
      return withSendTarget(bot, target, () => tgt.kind === 'private'
        ? bot.sendPrivateMessage(tgt.id, message, options)
        : bot.sendMessage(tgt.id, message, options))
    }
    return hooks?.transmit ? hooks.transmit(send) : send()
  }

  function recordDeliveryTypes(chatId, message, queued = false) {
    const scope = outputScope.getStore()
    if (scope?.chatId !== chatId) return
    const types = queued ? scope.queuedTypes : scope.sentTypes
    for (const segment of message) types?.add(segment.type)
  }

  function reportDelivery(chatId, result, scope, isCurrent) {
    if (!scope || !hooks?.delivery || isDisposed() || result?.queued) return
    try {
      if (!isCurrent || isCurrent()) hooks.delivery(chatId, result?.message_id, scope)
    } catch (error) {
      log.debug?.('发送回执通知失败')
    }
  }

  function stripAcpSegments(message) {
    const out = []
    for (const part of message) {
      if (part.type !== 'text') {
        out.push(part)
        continue
      }
      const value = stripAcpLeak(partText(part))
      if (value) out.push(text(value))
    }
    return out
  }

  async function sendSegments(chatId, message, note, opts: SendSegmentsOptions = {}) {
    const {
      force = false,
      isCurrent = null,
      throwOnError = false,
      timeoutMs,
      quiet = false,
      queueKind = 'reply',
      queueTtlMs,
      sensitive = false,
    } = opts
    if (isDisposed()) return null
    const selfId = botOf()?.selfId
    const scope = outputScope.getStore()
    const replyCurrent = () =>
      scope?.chatId !== chatId ||
      !scope.incomingReply ||
      (!scope.replyToken?.superseded && groupChatAllowed(chatId))
    if (!replyCurrent()) return null
    let verdict = opts.outboundVerdict || null
    if (wantsOutbound(opts)) {
      verdict = passOutbound({
        chatId,
        note,
        sourceModule: opts.sourceModule,
        enginePolicy: opts.enginePolicy,
        cause: opts.cause,
        itemId: opts.itemId,
        kind: 'segments',
      })
      if (verdict.action === 'deny') {
        log.info(
          `出站被策略拦下（${verdict.reason || 'deny'}）→ ${chatId}：${opts.sourceModule || opts.enginePolicy || ''} [${note || ''}]`,
        )
        return null
      }
      opts = {
        ...opts,
        sourceModule: undefined,
        enginePolicy: undefined,
        cause: undefined,
        itemId: undefined,
      }
    }
    const cfg = getConfig()
    const tgt = targetOf(chatId)
    if (!tgt) return settleOutboundFailed(verdict)
    const cleaning = cleaningFor(chatId)
    const attempted = !sensitive && scope?.bubbles ? textOf(message) : ''
    message = cleanOutboundSegments(message, cleaning)
    if (!message.length) return settleOutboundFailed(verdict)
    if (!sensitive && hooks?.send) {
      try {
        const next = await hooks.send(message, { chatId, note, force })
        if (next === null) {
          log.info(`扩展模块拦下了 → ${chatId}：${note}`)
          return settleOutboundFailed(verdict)
        }
        if (Array.isArray(next)) message = next
      } catch (error) {
        log.warn('扩展模块改写发送内容出错：', sensitive ? '敏感命令回执' : error.message)
      }
    }

    message = cleanOutboundSegments(message, cleaning)

    if (cfg.chat?.acpSanitize?.enabled !== false) {
      message = stripAcpSegments(message)
      if (!message.length) return settleOutboundFailed(verdict)
    }
    const capped = capOutboundSegments(message)
    if (capped.trimmed) {
      const kept = capped.message
        .filter((part) => part.type === 'text')
        .reduce((n, part) => n + partText(part).length, 0)
      log.warn(`出站正文超长，已截断 → ${chatId}：${capped.total} 字 → ${kept} 字`)
      message = capped.message
    }
    if (!message.length || isDisposed() || !replyCurrent() || (isCurrent && !isCurrent()))
      return settleOutboundFailed(verdict)
    const cap = activeCapture()
    if (cap) {
      cap.push({ chatId, note, message })
      recordDeliveryTypes(chatId, message)
      if (outputScope.getStore()?.chatId === chatId) outputScope.getStore().sent++
      settleOutbound(verdict, 'sent')
      return { message_id: 'sim-' + cap.length, simulated: true }
    }
    if (!force && !cfg.enabled) {
      log.info(`总开关关着，没发 → ${chatId}：${note}`)
      return settleOutboundFailed(verdict)
    }
    const deliveryScope =
      !sensitive ? hooks?.deliveryScope?.(chatId, pnow(), selfId) : null
    try {
      const reply = scope?.chatId === chatId && scope.incomingReply ? scope.replyToken : undefined
      if (reply) reply.sending = true
      const { result: r, elements, review } = await captureSentContent<any>(botOf(), tgt.id, () =>
        transmit(
          tgt,
          message,
          timeoutMs,
          opts.sourceUserId,
          scope?.chatId === chatId ? scope.replyToken?.replyTo : undefined,
          selfId,
        ),
      ).finally(() => {
        if (reply) reply.sending = false
      })
      if (review && scope?.chatId === chatId) scope.review ??= review
      if (!acknowledged(r)) return settleOutboundFailed(verdict)
      if (scope?.chatId === chatId && scope.incomingReply && scope.replyToken)
        scope.replyToken.sent = true
      message = elements ?? message
      let rendered = ''
      if (scope?.chatId === chatId && !sensitive && scope.bubbles) {
        if (attempted !== textOf(message)) scope.textChanged = true
        rendered = message
          .map((part) => {
            if (part.type === 'text') return partText(part)
            if (part.type === 'voice') return opts.spoken || '[语音]'
            if (part.type === 'image') return '[图片]'
            if (part.type === 'video') return '[视频]'
            if (part.type === 'file') return '[文件]'
            if (part.type === 'face' || part.type === 'sticker') return '[表情]'
            if (part.type === 'forward') return '[合并转发]'
            if (part.type === 'at') return '@' + (part.attrs?.name || part.attrs?.id || '')
            return ''
          })
          .join('')
          .trim()
        if (rendered) scope.bubbles.push(rendered)
      }
      const sentId =
        r?.message_id ??
        r?.id ??
        (Array.isArray(r) ? r.find((x) => x?.message_id ?? x?.id)?.message_id : undefined)
      if (sentId !== undefined) {
        if (scope?.chatId === chatId) {
          scope.messageIds?.push(String(sentId))
          const answered = scope.replyToken?.answeredIds
          if (answered && rendered) {
            answered.add(String(sentId))
            if (answered.size > 128) answered.delete(answered.values().next().value!)
          }
          if (rendered) scope.receipts?.push({ mid: String(sentId), text: rendered })
        }
        sentIds.add(String(sentId))
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value)
      }
      bump('sent')
      if (message.some((part) => part.type === 'voice')) bump('voice')
      if (message.some((part) => part.type === 'image')) bump('images')
      if (message.some((part) => part.type === 'video')) bump('videos')
      recordDeliveryTypes(chatId, message)
      if (outputScope.getStore()?.chatId === chatId) outputScope.getStore().sent++
      settleOutbound(verdict, 'sent')
      if (opts.proactive) await noteProactive(chatId, message, opts)
      reportDelivery(chatId, r, deliveryScope, isCurrent)
      return r
    } catch (error) {
      if (!replyCurrent()) return settleOutboundFailed(verdict)
      if (
        !scope?.replyToken?.replyTo &&
        opts.queue !== false &&
        !sensitive &&
        selfId &&
        outbox &&
        isDefiniteFailure(error)
      ) {
        const q = outbox.add({
          selfId,
          message,
          chatId,
          note,
          kind: queueKind,
          ttlMs: queueTtlMs,
          deliveryScope,
          proactive: opts.proactive ? String(opts.proactiveCause || 'proactive') : '',
          incomingReply: scope?.chatId === chatId && Boolean(scope.incomingReply),
          replySenders:
            scope?.chatId === chatId && scope.replyToken?.replySenders
              ? [...scope.replyToken.replySenders]
              : undefined,
        })
        if (q.ok) {
          log.warn(`发到 ${chatId} 时网关还没就绪，已排队补发：${note || error.message}`)
          recordDeliveryTypes(chatId, message, true)
          return { queued: true, queuedId: q.id }
        }
        log.warn(`发到 ${chatId} 失败，且无法入队（${q.message}）：`, error.message)
      }
      bump('errors')
      const detail = sensitive ? '敏感命令回执发送失败' : error.message
      log.warn(`发到 ${chatId} 失败：`, detail)
      settleOutbound(verdict, isDefiniteFailure(error) ? 'failed' : 'uncertain')
      if (throwOnError) throw error
      if (!quiet) failStore.getStore()?.push(detail)
      return null
    }
  }

  function settleOutboundFailed(verdict) {
    settleOutbound(verdict, 'failed')
    return null
  }

  const quote = (chatId, replyId) =>
    replyId && botOf()?.supports('quote', roomOf(chatId)?.kind) !== false
      ? [{ type: 'quote', attrs: { id: String(replyId) } }]
      : []

  return {
    settleOutboundFailed, text, partText, sendSegments, quote, targetOf, transmit,
    recordDeliveryTypes, reportDelivery, stripAcpSegments,
  }
}
