import { replySenders, replyAuthor, replySnapshot } from './reply-snapshot.ts'
import { finishTurn } from './finish-turn.ts'
import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
import { captureTarget } from '../../../../src/core/bot/target-scope.ts'
import { acceptInput } from './principals.ts'
import { taskStep } from '../subagent/round.ts'
import { acceptSupplement } from './options.ts'
import { stripImageNotes } from '../media/image-notes.ts'
import { recordSessionUsage } from '../../../../src/core/llm/usage/usage.ts'
import { withChatSettings } from '../context/settings.ts'
import { sessionKey, assistantReplyText, SOURCE_KIND } from '../context/context.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import { everyStepMode as everyStepOn, adoptInterim, mergeStepText, similarText, takeInterim } from './steps.ts'
import { markerApplies } from '../../../../src/chat/reply/context/reply-marker.ts'

const hostNotices = new Set([
  'agent-instructions', 'chess-context', 'compact-basic', 'compact-checkpoint',
  'model-selection', 'plan-mode', 'ptc-mode', 'repeat-tool-reminder', 'runtime-context',
  'skill-catalog', 'time-context', 'tmux-context', 'user-approval',
])
const backgroundSources = new Set(['timer', 'job', 'cron', 'automation', 'schedule', 'scheduled-task'])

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
        if (st.turnToken) {
          st.turnToken.usedTool = true
          if (
            d.message.content.some(
              (b) =>
                (b?.type === 'tool-call' || b?.type === 'tool_use') &&
                !['aura-tool-task', 'aura-tool-load_tools'].includes(b.name),
            )
          )
            st.turnToken.working = true
        }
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
    return finishTurn({
      event, st, hooks, chatId, slowNoticeSent, key, clearSlowNotices, release, sessionPersona, pnow,
      clearRunning, stopTyping, log, recordReceipt, refreshQueuedTools, closeGroupGate, store,
      notifyFailure, recoverInput, deliver, sendChain,
    })
  }

  return { onSessionEvent }
}
