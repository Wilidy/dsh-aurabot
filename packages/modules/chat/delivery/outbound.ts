export { externalMedia } from './media-sender.ts'
import { createTransport } from './transport.ts'
import { createMediaSender } from './media-sender.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { MissingVoiceRenderer } from '../../../../src/core/message/element/voice-element.ts'
import { readFileSync } from 'node:fs'
import { cleanOutboundText } from '../../../../src/chat/reply/index.ts'
import { fencedParts } from '../../../../src/chat/reply/format/code-fences.ts'
import { stripRetiredFaces } from '../../../../src/chat/reply/format/sanitize.ts'
import { splitSpeakable } from '../../../../src/chat/reply/format/speech.ts'
import { expandMentions, hasMention } from '../format/mentions.ts'
import { activeCapture, failStore } from '../context/context.ts'
import { sharedRoomId, isSharedRoom, roomOf } from '../../../../src/core/bot/room.ts'
import { isDefiniteFailure } from '../../../../src/core/bot/delivery.ts'

type SendOptions = Record<string, any>
type SendTextOptions = SendOptions
type SendVoiceOptions = SendOptions
type DeliverOptions = SendOptions

export interface OutboundDeps {
  [key: string]: any
}

export function createOutbound(deps: OutboundDeps) {
  const {
    getConfig,
    log,
    bot: botOf,
    outbox,
    stickers,
    tts,
    hooks,
    isDisposed,
    bump,
    pnow,
    sentIds,
    outputScope,
    outputSources,
    currentPromptSources,
    groupChatAllowed,
    cleaningFor,
    membersOf,
    wantsOutbound,
    passOutbound,
    settleOutbound,
    noteProactive,
    pause,
  } = deps

  const {
    settleOutboundFailed, text, partText, sendSegments, quote, targetOf, transmit,
    recordDeliveryTypes, reportDelivery, stripAcpSegments,
  } = createTransport({
    botOf, outputScope, deps, hooks, isDisposed, log, groupChatAllowed, wantsOutbound,
    passOutbound, getConfig, cleaningFor, settleOutbound, pnow, sentIds, bump, noteProactive,
    outbox,
  })
  async function sendText(
    chatId,
    body,
    replyId,
    missed,
    _reserved?: undefined,
    opts: SendTextOptions = {},
  ) {
    let verdict = opts && opts.outboundVerdict ? opts.outboundVerdict : null
    if (wantsOutbound(opts)) {
      verdict = passOutbound({
        chatId,
        text: body,
        sourceModule: opts.sourceModule,
        enginePolicy: opts.enginePolicy,
        cause: opts.cause,
        itemId: opts.itemId,
        kind: 'text',
      })
      if (verdict.action === 'deny') {
        log.info(
          `出站被策略拦下（${verdict.reason || 'deny'}）→ ${chatId}：${opts.sourceModule || opts.enginePolicy || ''}`,
        )
        return null
      }
      opts = {
        ...opts,
        sourceModule: undefined,
        enginePolicy: undefined,
        cause: undefined,
        itemId: undefined,
        outboundVerdict: undefined,
      }
    }
    body = cleanOutboundText(opts.literal ? body : stripRetiredFaces(body), cleaningFor(chatId))
    if (!body.trim()) return settleOutboundFailed(verdict)
    const chunks = opts.literal ? [{ value: body, code: true }] : fencedParts(body)
    const members =
      isSharedRoom(chatId) && chunks.some(({ value, code }) => !code && hasMention(value))
        ? await membersOf(sharedRoomId(chatId))
        : null
    const parts = chunks.flatMap(({ value, code }) => {
      if (code || !value.trim()) return [text(value)]
      const segments = [text(value)]
      return members && hasMention(value) ? expandMentions(segments, members, missed) : segments
    })
    if (
      !parts.length ||
      (parts.length === 1 && parts[0].type === 'text' && !partText(parts[0]).trim())
    )
      return settleOutboundFailed(verdict)
    return sendSegments(
      chatId,
      [...quote(chatId, replyId), ...parts],
      (replyId ? '[引用] ' : '') + body.slice(0, 60),
      verdict ? { ...opts, outboundVerdict: verdict } : opts,
    )
  }

  function sendVoice(chatId, body, replyId, opts: SendVoiceOptions = {}) {
    return captureTarget(chatId).run(() => synthesize(chatId, body, replyId, opts))
  }

  async function synthesize(chatId, body, replyId, opts: SendVoiceOptions) {
    body = cleanOutboundText(body, cleaningFor(chatId))
    if (!body.trim()) return false
    const fallback = () =>
      sendText(chatId, body, replyId, undefined, undefined, { literal: opts.modelReply })
    if (botOf()?.supports('voice', roomOf(chatId)?.kind) === false) return Boolean(await fallback())
    const renderOnSend = !activeCapture() && tts?.renderInTransport?.()
    if (!renderOnSend && !activeCapture() && typeof hooks?.beforeVoice === 'function') {
      try {
        const reviewed = await hooks.beforeVoice(chatId, body)
        if (reviewed?.cancelled) {
          const scope = outputScope.getStore()
          if (reviewed.review && scope?.chatId === chatId) scope.review ??= reviewed.review
          return false
        }
        if (typeof reviewed?.text === 'string') {
          body = cleanOutboundText(reviewed.text, cleaningFor(chatId))
          if (!body.trim()) return false
        }
      } catch (error) {
        log.warn(
          '语音发送前钩子出错，按原文继续：',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    const botRef = roomOf(chatId) ?? botOf()
    const voiceCfg = getConfig().voice
    let part, engine, extras
    try {
      const split = splitSpeakable(body)
      extras = split.extras
      if (!split.spoken) throw new Error('这条语音里只有表情/符号，没有能念的字')
      if (renderOnSend) {
        part = { type: 'voice', attrs: {}, children: [{ type: 'text', attrs: { content: split.spoken } }] }
      } else {
        const voice = await tts.speak(split.spoken, { bot: botRef })
        engine = voice.engine
        part = voicePart(readFileSync(voice.file).toString('base64'))
      }
    } catch (error) {
      if (error instanceof MissingVoiceRenderer) return false
      log.warn('语音没合成出来，改发文字：', error.message)
      await fallback()
      return false
    }
    if (replyId) log.debug(`语音条单独发，不带引用和 @：${chatId}`)
    try {
      const r = await sendSegments(
        chatId,
        [part],
        renderOnSend ? '[语音]' : `[语音·${engine}] ${body.slice(0, 40)}`,
        { throwOnError: true, spoken: body },
      )
      if (r || !getConfig().enabled) {
        if (extras && voiceCfg.emojiSeparate !== false) {
          try {
            if (getConfig().enabled && !opts.simulate) await pause(1200)
            const sent = await sendText(chatId, extras, undefined, undefined, undefined, {
              literal: opts.modelReply,
              quiet: true,
            })
            log.debug(sent ? `语音后面补发了一条表情：${chatId}` : '表情没补发出去（不影响语音条）')
          } catch (error) {
            log.debug('表情没补发出去：', error.message)
          }
        }
        return true
      }
      const message = '语音没有发送'
      log.warn(message)
      failStore.getStore()?.push(message)
      return false
    } catch (error) {
      if (isDefiniteFailure(error)) {
        log.warn('语音没发出去，改发文字：', error.message)
        await fallback()
      } else {
        log.warn('语音发送结果不确定，不再改发文字：', error.message)
        failStore.getStore()?.push(error.message)
      }
      return false
    }
  }

  const {
    voicePart, sendVoiceFile, sendFile, sendSticker, localImageBlocked, sendImage,
    sendReplyElements, checkSendableFile,
  } = createMediaSender({
    isDisposed, sendSegments, getConfig, log, quote, targetOf, botOf, cleaningFor, transmit, bump,
    outputScope, stickers,
  })
  function silenceTurn(chatId, reason = '她选择不说话') {
    log.info(`${chatId}：${reason}`)
    return { silent: true }
  }

  async function flushOutbox(maySend, onFlushed) {
    if (!outbox || botOf()?.status !== 'online') return { sent: 0, dropped: 0, left: 0 }
    return outbox.flush(
      (item) => {
        const tgt = targetOf(item.chatId)
        if (!tgt) throw Object.assign(new Error('补发目标无效'), { uncertain: true })
        return transmit(tgt, item.message, undefined, undefined, undefined, item.selfId)
      },
      (item) => {
        if (!item.selfId) return false
        const bot = botOf()
        if (isDisposed() || bot?.status !== 'online' || bot.selfId !== item.selfId) return 'defer'
        return maySend ? maySend(item) : true
      },
      onFlushed,
    )
  }

  return {
    targetOf,
    recordDeliveryTypes,
    reportDelivery,
    stripAcpSegments,
    sendSegments,
    settleOutboundFailed,
    quote,
    sendText,
    sendVoice,
    sendVoiceFile,
    sendFile,
    sendSticker,
    localImageBlocked,
    sendImage,
    sendReplyElements,
    silenceTurn,
    checkSendableFile,
    flushOutbox,
  }
}
