import { stripImageNotes } from '../media/image-notes.ts'
import { recordSessionUsage } from '../../../../src/core/llm/usage/usage.ts'
import { withChatSettings } from '../context/settings.ts'
import { isSharedRoom } from '../../../../src/core/bot/room.ts'
import { sessionKey, assistantReplyText, SOURCE_KIND } from '../context/context.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import {
  reasoningOf,
  everyStepMode as everyStepOn,
  adoptInterim,
  mergeStepText,
  similarText,
  takeInterim,
  rescueFromThinking,
} from './steps.ts'
import { replyMessageFrames } from '../../../../src/chat/reply/format/messages.ts'
import {
  markerApplies,
  extractMarkedReply,
} from '../../../../src/chat/reply/context/reply-marker.ts'
import { parseInterruptibleTag } from '../../../../src/chat/reply/format/interruptible-tag.ts'
import { randomUUID } from 'node:crypto'
import { redact } from '../../../../src/core/support/log/redact.ts'

function replySenders(state) {
  return [...new Set([...(state.senders || []), ...(state.authoritySenders || [])])]
}

function replyAuthor(state): string | undefined {
  return (
    state.directRequester?.uid ||
    (state.senders?.size === 1 ? state.senders.values().next().value : undefined)
  )
}

export function createTurnEvents({
  refreshQueuedTools,
  isDisposed,
  selfId,
  sessionToChat,
  store,
  findSession,
  turnState,
  getConfig,
  log,
  chainSend,
  deliver,
  slowNoticeSent,
  clearSlowNotices,
  turnGuard,
  stopTyping,
  mounted,
  release,
  conversationArchive,
  sendChain,
  hooks,
}: any) {
  const { pnow, sessionPersona } = store
  const { clearRunning, markRunning } = turnGuard

  function textOf(message) {
    if (!message || !Array.isArray(message.content)) return ''
    return message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
  }

  function onSessionEvent(session, event) {
    if (isDisposed()) return
    const key = sessionKey(session && session.id)

    const found = sessionToChat.has(key) ? null : findSession(key)
    const chatId = sessionToChat.get(key) || found?.chatId
    if (!chatId || !event) return
    recordSessionUsage(key, chatId, event)
    return personaScope.run(sessionPersona.get(key) || pnow(), () =>
      withChatSettings(chatId, () => onPersonaSessionEvent(key, chatId, event)),
    )
  }

  function onPersonaSessionEvent(key, chatId, event) {
    const st = turnState.get(key) || { lastTurn: -1, text: '', senders: new Set() }
    turnState.set(key, st)
    function recordReceipt(id: string) {
      const namespace = st.archiveNamespace
      const persona = st.archivePersona
      const contextAt = st.archiveContextAt
      const enabled =
        namespace &&
        !st.suppressDelivery &&
        !chatId.startsWith('system:') &&
        getConfig().conversationContext?.enabled === true
      const speakerId = enabled ? selfId() || '' : ''
      return async (receipt) => {
        if (enabled && receipt?.sent && getConfig().conversationContext?.enabled === true) {
          try {
            await conversationArchive(namespace).append(chatId, {
              role: 'assistant',
              personaId: persona?.id,
              personaName: persona?.name,
              text: receipt.sent,
              id: key + ':' + id,
              contextAt,
              speakerId,
            })
          } catch (error) {
            log.warn('对话记忆保存失败：', error.message)
          }
        }
        return receipt
      }
    }
    if (
      st.turnToken &&
      event.type !== 'user/message' &&
      event.type !== 'turn/end' &&
      typeof event.data === 'object' &&
      event.data
    ) {
      const delta = String(event.data.delta ?? event.data.text ?? '')
      if (delta) {
        st.interruptibleProbe = ((st.interruptibleProbe || '') + delta).slice(-256)
        const flag = parseInterruptibleTag(st.interruptibleProbe)
        if (flag !== null) st.turnToken.interruptible = flag
      }
    }
    if (event.type === 'user/message') {
      const message = event.data?.message ?? event.data
      const source = event.data?.source ?? message?.source

      if (source?.kind === SOURCE_KIND) return
      if (source?.kind === 'user') {
        st.directOwner = true
        st.toolRound = Symbol()
        refreshQueuedTools?.(key)
        if (!st.senders.size) st.speakers = []
      }
      const direct = textOf(message)
      if (direct) {
        if (st.lastText) st.prevText = st.lastText
        st.lastText = direct.slice(-600)
      }
      return
    }
    if (event.type === 'assistant/message') {
      const d = event.data || {}
      if (d.interrupted || st.turnToken?.superseded) return

      const th = reasoningOf(d.message)
      if (th) st.thinking = { turn: d.turn, text: th }
      const hasToolCall = Boolean(
        d.message?.content?.some((b) => b && (b.type === 'tool-call' || b.type === 'tool_use')),
      )
      const internal = st.system || st.suppressDelivery || chatId.startsWith('system:')
      const requireMarker = !internal && markerApplies(getConfig(), chatId)
      const fullBody = textOf(d.message)
      if (st.imageReview && !internal && !hasToolCall) st.imageNoteRaw = fullBody
      const body = internal ? fullBody : stripImageNotes(fullBody)
      if (st.turnToken) {
        const flag = parseInterruptibleTag(`${th || ''}\n${body || ''}`)
        if (flag !== null) st.turnToken.interruptible = flag
      }
      const raw = internal
        ? hasToolCall
          ? ''
          : body
        : stripImageNotes(assistantReplyText(d.message, requireMarker))
      if (!internal && !hasToolCall && body) st.rawReplyText = body
      if (requireMarker && body && !hasToolCall)
        st.missingReplyMarker = !extractMarkedReply(body).found
      st.toolText = !internal && hasToolCall ? raw : ''

      if (hasToolCall) st.sawToolCall = true

      const framedToolReply = hasToolCall && raw.startsWith('<message>')
      if (framedToolReply && !internal) {
        const calls = d.message.content.filter(
          (block) => block.type === 'tool-call' || block.type === 'tool_use',
        )
        const stepKey = JSON.stringify([d.turn, d.step, calls.map((call) => call.id), raw])
        if (st.toolPreface?.key === stepKey) return
        const text = mergeStepText(st.lastTurn === d.turn ? st.text : '', raw)
        const options = {
          sourceUserId: replyAuthor(st),
          sourceUserIds: replySenders(st),
          own: true,
          modelReply: true,
          interim: true,
          onDelivered: st.onDelivered,
          incomingReply: Boolean(st.turnToken),
          replyToken: st.turnToken,
          quoteIds: st.quoteIds,
        }
        const delivery = chainSend(
          chatId,
          () => deliver(chatId, text, options),
          '工具前回复发送出错：',
        ).then(recordReceipt('preface:' + d.turn + ':' + d.step))
        st.toolPreface = {
          key: stepKey,
          turn: d.turn,
          delivery,
          text: mergeStepText(st.toolPreface?.turn === d.turn ? st.toolPreface.text : '', text),
        }
        st.lastTurn = d.turn
        st.text = st.mergedText = st.interimText = st.toolText = ''
        return
      }

      st.lastTurn = d.turn

      if (everyStepOn(getConfig().chat?.everyStep, st)) {
        st.text = raw || st.text
        st.mergedText = ''
      } else {
        const adopted = adoptInterim(st, { turn: d.turn, step: d.step })
        if (adopted) st.mergedText = mergeStepText(st.mergedText, adopted)
        if (raw) st.mergedText = mergeStepText(st.mergedText, raw)
        st.text = st.mergedText || st.text
      }

      if (raw && !internal && everyStepOn(getConfig().chat?.everyStep, st)) {
        const dupThreshold = Number(getConfig().chat?.dupSimilarity ?? 0.45)
        const prevSameTurn = st.interimTurn === d.turn ? String(st.interimText || '') : ''
        const repeated = Boolean(prevSameTurn) && similarText(prevSameTurn, raw) >= dupThreshold
        const prev = takeInterim(st, { turn: d.turn, step: d.step, text: raw })
        if (repeated && prev) {
          log.debug(`${chatId}：这一段和上一段重复（相似度 ≥ ${dupThreshold}），不再单发`)
        }
        if (prev && !repeated) {
          log.debug(`${chatId}：分条发出上一段（${prev.length} 字）`)
          const onDelivered = st.onDelivered
          const sourceUserId = replyAuthor(st)
          const sourceUserIds = replySenders(st)
          const replyToken = st.turnToken
          const incomingReply = Boolean(replyToken)
          const { quoteIds } = st
          chainSend(
            chatId,
            () =>
              deliver(chatId, prev, {
                own: true,
                modelReply: true,
                interim: true,
                onDelivered,
                replyToken,
                incomingReply,
                sourceUserId,
                sourceUserIds,
                quoteIds,
              }),
            '分条发送出错：',
          ).then(recordReceipt('step:' + d.turn + ':' + d.step))
        }
      }
      return
    }
    if (event.type === 'turn/end') {
      st.sawToolCall = false
      st.turnNotes = []
      hooks?.clearTurnReminders?.(chatId)
      slowNoticeSent.delete(key)
      clearSlowNotices(key)
      const turnToken = st.turnToken
      clearRunning(chatId, key)
      stopTyping(key)
      const d = event.data || {}
      const completed = d.reason && d.reason.kind === 'completed'
      if (
        completed &&
        !turnToken?.superseded &&
        st.lastTurn === d.turn &&
        st.imageReview &&
        st.imageNoteRaw
      ) {
        try {
          st.imageReview(st.imageNoteRaw)
        } catch (error) {
          log.debug?.('图片描述缓存写入失败', error.message)
        }
      }
      st.imageNoteRaw = ''
      let text = !turnToken?.superseded && st.lastTurn === d.turn ? st.text : ''
      st.mergedText = ''
      const preface = st.toolPreface?.turn === d.turn ? st.toolPreface : null
      st.toolPreface = null
      let fromThinking = false

      if (
        !turnToken?.superseded &&
        !text &&
        !preface &&
        completed &&
        getConfig().chat?.rescueFromThinking &&
        st.thinking &&
        st.thinking.turn === d.turn
      ) {
        const draft = rescueFromThinking(st.thinking.text)
        const rescued =
          st.system || st.suppressDelivery
            ? draft
            : replyMessageFrames(
                markerApplies(getConfig(), chatId) ? extractMarkedReply(draft).text : draft,
              )
        if (rescued) {
          text = rescued
          fromThinking = true
          log.info(`${chatId}：整轮没有正文，从思考里捞回一段（${rescued.length} 字）`)
        }
      }

      if (
        !turnToken?.superseded &&
        !text &&
        completed &&
        st.missingReplyMarker &&
        markerApplies(getConfig(), chatId)
      ) {
        st.missingReplyMarker = false
        if (!st.markerRetried) {
          st.markerRetried = true
          const rec = mounted.get(key)
          const agent = rec && rec.agent
          if (agent && typeof agent.followup === 'function') {
            log.info(`${chatId}：输出里没有正文标记，要求重写一次`)
            try {
              markRunning(chatId)
              const msg = {
                id: randomUUID(),
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: '（系统提醒，不是对方说的话）你刚才的输出没有正文标记，这条发不出去。现在重新输出：只写 ⟦REPLY⟧<message>你要说的话</message>⟦/REPLY⟧，标记外面不要有任何内容。',
                  },
                ],
                source: {
                  kind: SOURCE_KIND,
                  speaker: {
                    role: 'system',
                    chat: isSharedRoom(chatId) ? 'group' : 'private',
                  },
                },
              }

              agent.followup(msg).catch((error) => {
                log.warn('重写请求失败：', error.message)
                release(chatId)
              })
            } catch (error) {
              log.warn('重写请求发不出去：', error.message)
              release(chatId)
            }
          } else {
            release(chatId)
          }
          return
        } else {
          log.info(`${chatId}：重写后仍然没有正文标记，这轮不发`)
          text = ''
        }
      }
      st.thinking = null
      st.toolText = ''
      st.interruptibleProbe = ''

      const recordFinal = recordReceipt('turn:' + d.turn)
      if (st.pendingArchiveNamespace) {
        st.archiveNamespace = st.pendingArchiveNamespace
        st.archivePersona = st.pendingArchivePersona
        st.pendingArchivePersona = undefined
        st.pendingArchiveNamespace = ''
        st.archiveContextAt = st.pendingArchiveContextAt
        st.pendingArchiveContextAt = 0
      }
      const sys = st.system
      const wantVoice = Boolean(st.wantVoice)
      const quoteIds = st.quoteIds || []
      st.imageReview = st.pendingImageReview
      st.pendingImageReview = undefined
      st.quoteIds = st.pendingQuoteIds || []
      st.pendingQuoteIds = []
      st.messageId = st.pendingMessageId || ''
      st.pendingMessageId = ''
      const sourceUserId = replyAuthor(st)
      const sourceUserIds = replySenders(st)
      const onDelivered = st.onDelivered
      st.onDelivered = st.pendingOnDelivered || null
      st.pendingOnDelivered = null
      const suppressDelivery = Boolean(st.suppressDelivery)
      st.suppressDelivery = st.pendingSuppressDelivery || false
      st.pendingSuppressDelivery = false
      const onTurnEnd = st.onTurnEnd
      st.onTurnEnd = st.pendingOnTurnEnd || null
      st.pendingOnTurnEnd = null
      st.text = ''
      st.markerRetried = false
      st.missingReplyMarker = false

      st.senders = st.pendingSenders || new Set()
      st.pendingSenders = new Set()
      st.authoritySenders = st.pendingAuthoritySenders
      st.pendingAuthoritySenders = undefined
      st.directRequester = st.pendingDirectRequester || null
      st.pendingDirectRequester = null
      st.directOwner = false
      st.system = null
      st.turnToken = st.pendingTurnToken || null
      st.toolRound = st.senders.size ? Symbol() : undefined
      st.pendingTurnToken = null
      st.wantVoice = false

      if (st.senders.size) refreshQueuedTools?.(key)
      if (sys) {
        if (completed) sys.resolve(text)
        else sys.reject(new Error('这一轮没正常结束：' + (d.reason?.kind || '?')))
        return
      }
      if (!completed) {
        const detail = String(d.reason?.error?.message || d.reason?.failure?.message || '')
          .replace(/\s+/g, ' ')
          .slice(0, 180)
        if (turnToken?.interrupted) {
          log.debug?.(`${chatId}：上一轮思考已被新消息打断`)
        } else {
          log.warn(
            `${chatId} 这一轮没正常结束（${d.reason?.kind || '?'}${detail ? '：' + redact(detail) : ''}），不发`,
          )
        }
        try {
          onTurnEnd?.({ ok: false, error: detail || String(d.reason?.kind || '这一轮没正常结束') })
        } catch (error) {
          log.debug('本轮失败回执出错：', error.message)
        }
        release(chatId, turnToken)
        return
      }
      if (chatId.startsWith('system:')) return
      if (!text && preface) {
        return preface.delivery
          .then((result) => {
            onTurnEnd?.({
              ok: Boolean(result?.sent && !result.failed),
              silent: !result?.sent,
              result,
              error: result?.errors?.[0] || '',
            })
          })
          .catch((error) => log.warn('工具前回复回执出错：', error.message))
          .finally(() => release(chatId, turnToken))
      }
      if (!text) {
        try {
          onTurnEnd?.({ ok: true, silent: true, text: '' })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return release(chatId, turnToken)
      }

      if (suppressDelivery) {
        try {
          onTurnEnd?.({ ok: true, silent: false, text, result: null, suppressed: true })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return release(chatId, turnToken)
      }

      const rawReply = st.rawReplyText || text
      st.rawReplyText = ''
      const sendLast = () =>
        deliver(chatId, text, {
          rawReply,
          wantVoice,
          quoteIds,
          sourceUserId,
          sourceUserIds,
          userText: st.lastText || '',
          own: true,
          modelReply: true,
          onDelivered,
          fromThinking,
          incomingReply: Boolean(turnToken),
          replyToken: turnToken,
        })
          .then(recordFinal)
          .then((result) => {
            try {
              onTurnEnd?.({
                ok: Boolean(result?.silent || (result && !result.failed && result.sent)),
                silent: Boolean(result?.silent),
                error: result?.errors?.[0] || '',
                result,
              })
            } catch (error) {
              log.debug('本轮投递回执出错：', error.message)
            }
          })
          .catch((error) => {
            log.warn('发送出错：', error.message)
            try {
              onTurnEnd?.({ ok: false, error: error.message })
            } catch (e) {
              log.debug('本轮失败回执出错：', e.message)
            }
          })
          .finally(() => release(chatId, turnToken))
      const pending = sendChain.get(chatId)
      if (pending) {
        const chained = pending.then(sendLast, sendLast)
        sendChain.set(chatId, chained)
        const done = () => {
          if (sendChain.get(chatId) === chained) sendChain.delete(chatId)
        }
        chained.then(done, done)
      } else {
        sendLast()
      }
    }
  }

  return { onSessionEvent }
}
