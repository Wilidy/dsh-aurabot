import { recordStep, recordDelivery } from '../../../../src/core/message/receipt.ts'
import { replySenders, replyAuthor, replySnapshot } from './reply-snapshot.ts'
import { inputRejected } from '../session/rejection.ts'
import { redact } from '../../../../src/core/support/log/redact.ts'

export function finishTurn({
  event, st, hooks, chatId, slowNoticeSent, key, clearSlowNotices, release, sessionPersona, pnow,
  clearRunning, stopTyping, log, recordReceipt, refreshQueuedTools, closeGroupGate, store,
  notifyFailure, recoverInput, deliver, sendChain,
}) {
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
      recordStep(turnToken, '本轮已停止或被替代')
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
    const wantVoice = st.wantVoice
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
    const desktopInput = st.directOwner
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
    st.wantVoice = st.pendingWantVoice
    st.pendingWantVoice = undefined

    if (st.senders.size || desktopInput) refreshQueuedTools?.(key)
    if (!st.senders.size && !sys) closeGroupGate?.(key)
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
    if (!completed) recordStep(turnToken, turnToken?.interrupted ? '新消息打断本轮' : '模型未正常完成')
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
        onTurnEnd?.({
          ok: false, error: detail || String(d.reason?.kind || '这一轮没正常结束'),
          generationFailed: !preface && !turnToken?.interrupted && !turnToken?.blocked && !turnToken?.superseded,
        })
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
          recordDelivery(turnToken, result)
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
      if (!turnToken?.blocked && !turnToken?.superseded) recordStep(turnToken, '本轮无回复内容')
      try {
        onTurnEnd?.({ ok: true, silent: true, text: '' })
      } catch (error) {
        log.debug('本轮结束回执出错：', error.message)
      }
      return finish()
    }

    if (suppressDelivery) {
      recordStep(turnToken, '本轮不向会话发送')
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
          recordDelivery(turnToken, result)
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
          recordStep(turnToken, '发送失败')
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
