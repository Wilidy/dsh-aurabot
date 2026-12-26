import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { acceptInput } from './principals.ts'
import { taskStep } from '../subagent/round.ts'
import { inputRejected } from '../session/rejection.ts'
import { acceptSupplement } from './options.ts'
import { stripImageNotes } from '../media/image-notes.ts'
import { recordSessionUsage } from '../../../../src/core/llm/usage/usage.ts'
import { withChatSettings } from '../context/settings.ts'
import { sessionKey, assistantReplyText, SOURCE_KIND } from '../context/context.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import {
  everyStepMode as everyStepOn,
  adoptInterim,
  mergeStepText,
  similarText,
  takeInterim,
} from './steps.ts'
import {
  markerApplies,
} from '../../../../src/chat/reply/context/reply-marker.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'

const hostNotices = new Set([
  'agent-instructions', 'chess-context', 'compact-basic', 'compact-checkpoint',
  'model-selection', 'plan-mode', 'ptc-mode', 'repeat-tool-reminder', 'runtime-context',
  'skill-catalog', 'time-context', 'tmux-context', 'user-approval',
])
const backgroundSources = new Set(['timer', 'job', 'cron', 'automation', 'schedule', 'scheduled-task'])

function replySenders(state) {
  return [...new Set([...(state.senders || []), ...(state.authoritySenders || [])])]
}

function replyAuthor(state): string | undefined {
  return (
    state.directRequester?.uid ||
    (state.senders?.size === 1 ? state.senders.values().next().value : undefined)
  )
}

function replySnapshot(token, state) {
  if (!token) return token
  const version = token.version
  return {
    ...token,
    answeredIds: (state.answeredIds ??= new Set<string>()),
    get superseded() {
      return (
        token.superseded ||
        token.blocked ||
        token.backgroundValid?.() === false ||
        token.version !== version ||
        Boolean(!token.sent && token.expires && Date.now() >= token.expires)
      )
    },
    set sending(value) {
      token.sending = value
    },
    get sending() {
      return token.sending
    },
    get sent() {
      return token.sent
    },
    set sent(value) {
      token.sent = value
    },
  }
}

export function createTurnEvents({
  notifyFailure,
  recoverInput,
  refreshQueuedTools,
  closeGroupGate,
  isDisposed,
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
  const { clearRunning } = turnGuard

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
    const run = turnState.get(key)?.runTarget ?? captureTarget(chatId).run
    const dispatch = () => run(() => personaScope.run(sessionPersona.get(key) || pnow(), () =>
      withChatSettings(chatId, () => onPersonaSessionEvent(key, chatId, event)),
    ))
    const policy = turnState.get(key)?.chatPolicy
    return policy ? chatPolicy.run(policy, dispatch) : dispatch()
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
      const speakerId = enabled ? st.archiveSelf || '' : ''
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
    if (event.type === 'user/message') {
      const message = event.data?.message ?? event.data
      const source = event.data?.source ?? message?.source

      if (source?.kind === SOURCE_KIND) {
        if (!acceptInput(st, message.id)) {
          if (!st.accepted) st.accepted = new Set()
          return
        }
        const token = st.turnToken
        if (token?.steerId && message.id === token.steerId) {
          token.steerId = undefined
          acceptSupplement(token, token.steerVersion)
          st.text = st.mergedText = st.interimText = st.rawReplyText = st.toolText = ''
          st.toolPreface = null
          log.debug?.(chatId + '：模型已接收补充，丢弃上一版草稿')
        }
        refreshQueuedTools?.(key)
        return
      }
      const kind = source?.kind
      if (hostNotices.has(kind)) return
      const background = backgroundSources.has(kind)
      if (kind && kind !== 'user' && !background && !source.principal && st.stagedInputs?.size &&
          !st.accepted?.size && !st.directOwner) return

      if (!st.accepted?.size) st.taskSourceId = undefined
      const operator = kind === 'user' && !source.principal
      if (operator) {
        st.directOwner = true
        st.toolRound = Symbol()
        refreshQueuedTools?.(key)
        if (!st.senders.size) st.speakers = []
      }
      if (!operator && !st.system && (background || !st.accepted?.size)) {
        st.accepted = new Set()
        st.taskSourceId = undefined
        st.speakers = []
        st.directOwner = false
        st.senders = new Set()
        st.authoritySenders = undefined
        st.directRequester = null
        st.messageId = ''
        st.toolRound = undefined
        refreshQueuedTools?.(key)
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
      if (d.interrupted || st.turnToken?.superseded || st.turnToken?.blocked) return

      const hasToolCall = Boolean(
        d.message?.content?.some((b) => b && (b.type === 'tool-call' || b.type === 'tool_use')),
      )
      const internal = st.system || st.suppressDelivery || chatId.startsWith('system:')
      const requireMarker = !internal && markerApplies(getConfig(), chatId)
      const fullBody = textOf(d.message)
      if (st.imageReview && !internal && !hasToolCall) st.imageNoteRaw = fullBody
      const body = internal ? fullBody : stripImageNotes(fullBody)
      const raw = internal
        ? hasToolCall
          ? ''
          : body
        : stripImageNotes(assistantReplyText(d.message, requireMarker))
      if (!internal && !hasToolCall && body) st.rawReplyText = body
      st.toolText = !internal && hasToolCall ? raw : ''

      if (hasToolCall) {
        st.sawToolCall = true
        if (st.taskRound?.closed) {
          st.toolText = ''
          taskStep(st, mounted?.get(key)?.agent, log)
          return
        }
        if (st.turnToken) st.turnToken.usedTool = true
      }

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
          replyToken: replySnapshot(st.turnToken, st),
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
          const replyToken = replySnapshot(st.turnToken, st)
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
      if (turnToken?.backgroundValid?.() === false) turnToken.blocked = true
      const finish = () => release(chatId, turnToken ?? key)
      const impression = {
        contextAt: st.archiveContextAt,
        selfId: st.archiveSelf,
        persona: st.archivePersona?.id || sessionPersona.get(key) || pnow(),
      }
      if (turnToken?.blocked || turnToken?.superseded) {
        st.text = st.rawReplyText = ''
      }
      clearRunning(chatId, key)
      stopTyping(key)
      const d = event.data || {}
      const stopped = st.taskRound?.stopped && turnToken && !turnToken.superseded && !turnToken?.blocked &&
        !turnToken?.toolsBlocked && !turnToken?.review && !st.system && !st.suppressDelivery && !st.directOwner
        ? st.taskRound.reply : ''
      st.taskRound = undefined
      const completed = !!stopped || (d.reason && d.reason.kind === 'completed')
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
      if (stopped) {
        text = '<message>' + stopped + '</message>'
        st.rawReplyText = ''
      }
      st.mergedText = ''
      const preface = st.toolPreface?.turn === d.turn ? st.toolPreface : null
      st.toolPreface = null
      st.toolText = ''

      const recordFinal = recordReceipt('turn:' + d.turn)
      if (st.pendingArchiveNamespace) {
        st.archiveSelf = st.pendingArchiveSelf
        st.pendingArchiveSelf = undefined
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
      st.taskSourceId = st.pendingTaskSourceId
      st.pendingTaskSourceId = undefined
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

      st.accepted = undefined
      st.senders = st.pendingSenders || new Set()
      st.pendingSenders = new Set()
      st.authoritySenders = st.pendingAuthoritySenders
      st.pendingAuthoritySenders = undefined
      st.directRequester = st.pendingDirectRequester || null
      st.pendingDirectRequester = null
      st.directOwner = false
      st.system = null
      const batch = st.inputBatch
      st.inputBatch = st.pendingInputBatch
      st.pendingInputBatch = undefined
      if (st.pendingRunTarget) {
        st.chatPolicy = st.pendingChatPolicy
        st.runTarget = st.pendingRunTarget
        st.pendingChatPolicy = st.pendingRunTarget = undefined
      }
      st.turnToken = st.pendingTurnToken || null
      st.toolRound = st.senders.size ? Symbol() : undefined
      st.pendingTurnToken = null
      st.wantVoice = false

      if (st.senders.size) refreshQueuedTools?.(key)
      else if (!sys) closeGroupGate?.(key)
      if (sys) {
        if (completed) sys.resolve(text)
        else sys.reject(new Error('这一轮没正常结束：' + (d.reason?.kind || '?')))
        return
      }
      if (turnToken?.backgroundValid && turnToken.blocked) {
        try { onTurnEnd?.({ ok: false, error: '后台发起方或会话已失效' }) } finally { finish() }
        return
      }
      if (completed && batch) store.accepted?.(chatId, key)
      if (!completed && !turnToken?.interrupted) void notifyFailure?.(chatId, d.reason)
      if (!completed && batch && recoverInput && inputRejected(d.reason)) {
        try {
          recoverInput(chatId, key, batch)
          onTurnEnd?.({ ok: false, error: '本轮输入被模型服务拒绝' })
        } finally {
          finish()
        }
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
        finish()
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
          .finally(finish)
      }
      if (!text) {
        try {
          onTurnEnd?.({ ok: true, silent: true, text: '' })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return finish()
      }

      if (suppressDelivery) {
        try {
          onTurnEnd?.({ ok: true, silent: false, text, result: null, suppressed: true })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return finish()
      }

      const rawReply = st.rawReplyText || text
      st.rawReplyText = ''
      const replyToken = replySnapshot(turnToken, st)
      const sendLast = () =>
        deliver(chatId, text, {
          rawReply,
          impressionSource: !sys && sourceUserIds.length ? {
            ...impression, speakers: sourceUserIds,
          } : undefined,
          wantVoice,
          quoteIds,
          sourceUserId,
          sourceUserIds,
          userText: st.lastText || '',
          own: true,
          modelReply: true,
          onDelivered,
          incomingReply: Boolean(turnToken),
          replyToken,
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
          .finally(finish)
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
