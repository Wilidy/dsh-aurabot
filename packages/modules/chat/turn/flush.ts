import { linkReceipt, recordStep } from '../../../../src/core/message/receipt.ts'
import type { PrivateMessage } from './enqueue.ts'
import { promptMessage } from '../format/prompt-message.ts'
import { mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { type ContentBlock } from '../context/context.ts'
import { isSessionBackoff } from '../../../../src/chat/session-backoff.ts'
import { groupBudgetReason, groupBurstReached, policyFor } from '../../../../src/chat/policy/rules/group.ts'
import { isOwner } from '../../../../src/chat/policy/rules/access.ts'

const INTERJECTION_QUEUE_MS = 15_000
const INTERJECTION_REPLY_MS = 90_000
function renderWindow(texts: Array<string | PrivateMessage>) {
  const seenSenders = new Set<string>()
  return texts
    .map((item) =>
      typeof item === 'string'
        ? item
        : promptMessage(item.row, item.body, item.quote, '', seenSenders),
    )
    .join('\n')
}


export function createFlush({
  groupRefs, pending, getConfig, RANK, isDisposed, groupChatAllowed, isBusy, running, busyTurns,
  log, pushToSession, stats, canSteer, turnSignature, activeBatches, busySessions, clearRunning,
  busy, release, groups, groupMusts, groupInterjects, groupEngagedRun, groupPrompt, lastSpeaker,
  groupAuthorization, takeBatch,
}) {
  function retainSessionMessages(chatId, p, content) {
    if (p.chat.kind === 'group') {
      p.retryContent = content
      p.retryArchiveMessages = p.archiveMessages
      p.retryQuery = p.query
      p.retrySpeakers = p.speakers
      p.retryRefs = groupRefs.get(p.chat.chatId) || {}
      p.images = []
      p.updates = []
    }
    const head = pending.get(chatId)
    const batches = head ? [head, ...(head.following || [])] : []
    if (head) {
      clearTimeout(head.timer)
      delete head.following
    }
    const next =
      !p.chat.replyTo &&
      batches.find(
        (batch) =>
          !batch.chat.replyTo && !batch.deferredPrivate && batch.policy === p.policy &&
          batch.sceneId === p.sceneId && batch.sceneScope === p.sceneScope,
      )
    p.following = batches.filter((batch) => batch !== next)
    if (next) {
      p.texts.push(...next.texts)
      p.queryTexts.push(...next.queryTexts)
      for (const [mid, source] of next.sourceMessages) p.sourceMessages.set(mid, source)
      p.updates.push(...next.updates)
      for (const mid of next.revoked) {
        p.revoked.add(mid)
        p.sourceMessages.delete(mid)
      }
      p.readyAt = next.readyAt
      p.groupEntries = [...p.groupEntries, ...next.groupEntries].slice(-20)
      for (const [id, state] of next.utterances) p.utterances.set(id, state)
      p.images = [...p.images, ...next.images].slice(0, mediaLimits(getConfig().media).maxImages)
      for (const note of next.turnNotes || []) {
        if (note && !p.turnNotes.includes(note)) p.turnNotes.push(note)
      }
      for (const id of next.messageIds) p.messageIds.add(id)
      for (const sender of next.senders) p.senders.add(sender)
      p.count += next.count
      p.wantVoice = next.wantVoice ?? p.wantVoice
      if ((RANK[next.mode] || 3) > (RANK[p.mode] || 3)) p.mode = next.mode
    }
    p.waiting = false
    p.timer = null
    pending.set(chatId, p)
  }

  async function flush(chatId) {
    if (isDisposed()) return
    const p = pending.get(chatId)
    if (!p) return
    clearTimeout(p.timer)
    if (!groupChatAllowed(chatId)) {
      pending.delete(chatId)
      return
    }

    if (
      isBusy(chatId) &&
      p.chat.kind === 'private' &&
      running.has(chatId) &&
      !busyTurns.get(chatId)?.superseded &&
      busyTurns.get(chatId)?.policy === p.policy &&
      !busyTurns.get(chatId)?.review &&
      p.chat.replyTo
    ) {
      pending.delete(chatId)
      if (p.count > 1) log.info(`${chatId}：合并了 ${p.count} 条消息一起插给她`)
      const content: ContentBlock[] = [{ type: 'text', text: renderWindow(p.texts) }, ...p.images]
      const query = p.queryTexts.join('\n')
      const [first, ...rest] = [...p.senders]
      try {
        const token = busyTurns.get(chatId)
        recordStep(p, '补充到当前对话')
        linkReceipt(p, token, true)
        for (const [mid, source] of p.sourceMessages) token?.sourceMessages?.set(mid, source)
        await pushToSession(p.chat, content, first, {
          wantVoice: p.wantVoice,
          extraSenders: rest,
          queryText: query,
          messageId: [...p.messageIds].at(-1),
          quoteIds: [...p.messageIds],
          turnNotes: p.turnNotes,
          steer: true,
          turnToken: busyTurns.get(chatId),
        })
      } catch (error) {
        if (isSessionBackoff(error)) {
          recordStep(p, '保留消息，等待重试')
          retainSessionMessages(chatId, p, content)
          return
        }
        stats.bump('errors')
        recordStep(p, '提交会话失败')
        log.error(`插话进 DSH 失败（${chatId}）：`, error.message)
      }
      return
    }

    const parent = p.parent
    const append = Boolean(
      parent &&
      !parent.superseded &&
      busyTurns.get(chatId) === parent &&
      !p.chain.appended &&
      !parent.steering &&
      running.has(chatId) &&
      canSteer(chatId),
    )
    if (!append && isBusy(chatId)) {
      p.waiting = true
      return
    }
    if (parent && !parent.superseded) p.chain.appended = true
    delete p.parent
    delete p.deferredPrivate
    takeBatch(chatId, p)
    if (p.count > 1) {
      recordStep(p, '合并 ' + p.count + ' 条消息')
      log.info(`${chatId}：合并了 ${p.count} 条消息一起交给她`)
    }
    let content
    const inputIds = new Set(p.messageIds)
    const interject = p.mode === 'interject'
    let reported = false
    const turnToken = append
      ? parent
      : {
          signature: turnSignature(chatId),
          policy: p.policy,
          replyTo: p.chat.replyTo,
          guildId: p.chat.guildId,
          replySenders: p.senders,
          sceneScope: p.sceneScope,
          sceneId: p.sceneId,
          sceneMode: p.mode,
          sourceIds: [...p.messageIds],
          sourceMessages: p.sceneScope
            ? new Map(
                p.groupEntries
                  .filter((row) => p.sourceMessages.has(row.mid))
                  .map((row) => [row.mid, p.sourceMessages.get(row.mid)]),
              )
            : p.sourceMessages,
          superseded: false,
          chain: p.chain || { started: Date.now() },
          version: 0,
          expires: interject ? Date.now() + INTERJECTION_REPLY_MS : 0,
          onDiscard: interject ? (reason: string) => {
            if (reported) return
            reported = true
            recordStep(p, reason === '话题已切换' ? '话题已切换，取消插话' : reason.endsWith('超时') ? '插话超时' : '本次插话已取消')
            log.info(chatId + '：主动插话取消，' + reason)
          } : undefined,
          revoked: p.revoked,
          toolsBlocked: p.revoked.size > 0 && !p.sourceMessages.size,
          recallBy: p.recallBy,
          recallUntil: p.recallUntil,
          interrupted: false,
          delivery: new AbortController(),
        }
    linkReceipt(p, turnToken, true)
    if (append) {
      parent.steering = true
      parent.steerReadOnly = p.revoked.size > 0 && !p.sourceMessages.size
      for (const [mid, source] of p.sourceMessages) parent.sourceMessages.set(mid, source)
      parent.sourceIds.push(...p.messageIds)
      for (const mid of p.revoked) parent.revoked.add(mid)
    } else {
      busyTurns.set(chatId, turnToken)
      activeBatches.set(turnToken, p)
      busySessions.delete(chatId)
      clearRunning(chatId)
      busy.set(chatId, Date.now())
    }
    try {
      if (!append && interject && groups?.scenes?.isRelevant?.(p.sceneScope, p.sceneId) === false) {
        turnToken.onDiscard('话题已切换')
        release(chatId, turnToken)
        return
      }
      if (!append && interject && Date.now() >= p.firstAt + INTERJECTION_QUEUE_MS) {
        turnToken.onDiscard('排队超时')
        release(chatId, turnToken)
        return
      }
      if (append && !turnToken.sent && turnToken.expires && Date.now() >= turnToken.expires) {
        turnToken.onDiscard?.('处理超时')
        release(chatId, turnToken)
        return
      }
      if (p.chat.kind === 'group' && !p.groupEntries.length && p.updates.length) {
        content = [{ type: 'text', text: p.updates.join('\n') }]
        p.archiveMessages = []
      } else if (p.chat.kind === 'group') {
        const now = Date.now()
        const cfg = getConfig()
        const policy =
          p.groupEntries.at(-1)?.budgetPolicy ??
          policyFor(cfg.group, cfg.group?.overrides, p.chat.groupId)
        const directFollowup = p.groupEntries.some((row) => row.scene?.directFollowup)
        if (
          p.sceneScope &&
          p.mode !== 'must' &&
          !directFollowup &&
          !p.budgetCharged &&
          groupBurstReached(policy, groups.groupSaid?.get(chatId) || [], now)
        ) {
          recordStep(p, '短时间发言已达上限')
          log.debug?.(`${chatId} 场景 ${p.sceneId} 跳过本轮：短时间发言已达上限`)
          release(chatId, turnToken)
          return
        }
        const budget =
          p.mode === 'must' ? groupMusts : p.mode === 'interject' ? groupInterjects : null
        if (budget && !p.budgetCharged) {
          const times = (budget.get(chatId) || []).filter((at) => now - at < 3600_000)
          const exempt =
            p.mode === 'must' &&
            (p.groupEntries.some((entry) => entry.authority >= 4) ||
              [...p.senders].some((id) => isOwner(cfg, id, p.chat)))
          const reason = groupBudgetReason(p.mode, policy, times, now, exempt)
          if (reason) {
            recordStep(p, reason)
            log.debug?.(`${chatId} 场景 ${p.sceneId} 跳过本轮：${reason}`)
            release(chatId, turnToken)
            return
          }
          if (!exempt) budget.set(chatId, [...times, now])
          p.budgetCharged = true
        }
        groupEngagedRun.set(
          chatId,
          p.mode === 'engaged' ? (groupEngagedRun.get(chatId) || 0) + 1 : 0,
        )
        if (p.sceneId)
          log.debug?.(
            `${chatId} 提交场景 ${p.sceneId}，消息 ${[...p.messageIds].join(',')}，等候 ${Date.now() - p.firstAt}ms`,
          )
        const refOffset = Math.max(0, ...Object.keys(p.retryRefs || {}).map(Number))
        const retainedImages = (p.retryContent || []).filter(
          (block) => block.type === 'image',
        ).length
        const imageRoom = Math.max(
          0,
          mediaLimits(getConfig().media).maxImages - p.images.length - retainedImages,
        )
        const gp = await groupPrompt(
          p.chat,
          p.mode,
          imageRoom,
          refOffset,
          p.groupEntries,
          (p.seenSenders ??= new Set<string>()),
          {
            replay: p.replayEntries,
            revoked: p.revoked,
            current: () => !turnToken.superseded && busyTurns.get(chatId) === turnToken,
          },
        )
        p.replayEntries = undefined
        if (isDisposed() || busyTurns.get(chatId) !== turnToken) return
        if (turnToken.superseded) return release(chatId, turnToken)
        if (gp.speakers.length) lastSpeaker.set(chatId, [...p.senders].pop() || gp.speakers.at(-1))
        const freshContent = [
          { type: 'text', text: [gp.text, ...p.updates].join('\n') },
          ...p.images,
          ...(gp.images || []),
        ]

        if (p.retryRefs)
          groupRefs.set(p.chat.chatId, { ...p.retryRefs, ...groupRefs.get(p.chat.chatId) })
        const retainedIds = new Set((p.retryArchiveMessages || []).map((message) => message.id))
        content = p.retryContent ? [...p.retryContent] : []
        if (!p.retryContent || gp.freshCount) content.push(...freshContent)
        else if (p.updates.length) content.push({ type: 'text', text: p.updates.join('\n') })

        if (p.previousImages?.length && !p.retryContent) {
          const used = content.filter((block) => block.type === 'image').length
          const images = p.previousImages.slice(
            0,
            Math.max(0, mediaLimits(getConfig().media).maxImages - used),
          )
          if (images.length)
            content.push(
              {
                type: 'text',
                text: '上一轮已经交给你的图片，供理解这次补充。已经回答或做过的事无需重复。',
              },
              ...images,
            )
        }
        for (const id of gp.freshIds || []) inputIds.add(id)
        p.preparedImages = content.filter((block) => block.type === 'image')
        p.query = [p.retryQuery, gp.query].filter(Boolean).join('\n')
        p.speakers = [...new Set([...(p.retrySpeakers || []), ...gp.speakers])]
        p.archiveMessages = [
          ...(p.retryArchiveMessages || []),
          ...gp.archiveMessages.filter((message) => !retainedIds.has(message.id)),
        ]
        for (const note of gp.turnNotes || []) {
          if (note && !p.turnNotes.includes(note)) p.turnNotes.push(note)
        }
        if (!p.retryContent || gp.freshCount) p.directRequester = gp.directRequester
      } else {
        content = [{ type: 'text', text: renderWindow(p.texts) }, ...p.images]
      }
      const [first, ...rest] = [...p.senders]

      const query = p.query ?? p.queryTexts.join('\n')
      if (p.revoked.size) {
        if (p.directRequester && p.revoked.has(p.directRequester.mid)) p.directRequester = null
        p.archiveMessages ??= []
      }
      recordStep(p, append ? '补充到当前对话' : '提交聊天会话')
      await pushToSession(p.chat, content, first, {
        wantVoice: p.wantVoice,
        extraSenders: rest,
        queryText: query,
        speakers: p.speakers,
        messageId: [...p.messageIds].at(-1),
        taskSourceId: p.senders.size === 1 && !p.revoked.size
          ? [...p.messageIds].findLast(mid => p.sourceMessages.get(mid)?.userId === first) : undefined,
        inputIds: [...inputIds],
        quoteIds:
          p.chat.kind === 'group'
            ? Object.values<{ mid: string }>(groupRefs.get(p.chat.chatId) || {}).map(
                (row) => row.mid,
              )
            : [...p.messageIds],
        turnNotes: p.turnNotes,
        turnToken,
        ...(append && { steer: true, steerVersion: p.version }),
        archiveMessages: p.archiveMessages,
        directRequester: p.directRequester,
        ...groupAuthorization(p, chatId),
      })
    } catch (error) {
      if (turnToken.superseded) {
        release(chatId, turnToken)
        return
      }
      if (append && running.has(chatId)) {
        log.warn(chatId + '：追加消息未完成，等待本轮结束', error.message)
        if (!turnToken.steerId) {
          recordStep(p, '保留消息，等待重试')
          retainSessionMessages(chatId, p, content)
          p.waiting = true
        }
        return
      }
      if (isSessionBackoff(error)) {
        recordStep(p, '保留消息，等待重试')
        retainSessionMessages(chatId, p, content)
        busyTurns.delete(chatId)
        busySessions.delete(chatId)
        busy.delete(chatId)
        clearRunning(chatId)
        return
      }
      release(chatId, turnToken)
      stats.bump('errors')
      recordStep(p, '提交会话失败')
      log.error(`转进 DSH 失败（${chatId}）：`, error.message)
    } finally {
      if (append) {
        parent.steering = false
        if (parent.ended && !running.has(chatId)) release(chatId, parent)
      }
    }
  }

  return { flush }
}
