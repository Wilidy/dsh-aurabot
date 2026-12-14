import { AsyncLocalStorage } from 'node:async_hooks'
import { promptMessage, type PromptMessageRow } from '../format/prompt-message.ts'
import type { Element } from '../../../../src/core/message/element/element.ts'
import { completionScore, isConversationLeadIn } from './completeness.ts'
import { mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { type ContentBlock } from '../context/context.ts'
import { isSessionBackoff } from '../../../../src/chat/session-backoff.ts'
import {
  groupBudgetReason,
  groupBurstReached,
  policyFor,
} from '../../../../src/chat/policy/rules/group.ts'
import { isOwner } from '../../../../src/chat/policy/rules/access.ts'

type PrivateMessage = { row: PromptMessageRow; body: Element[]; quote?: string }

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

export function createTurnQueue({
  getConfig,
  log,
  isDisposed,
  turnGuard,
  groups,
  stats,
  classify = completionScore,
  groupPrompt,
  lastSpeaker,
  pushToSession,
  cancelActiveTurn,
}: any) {
  const {
    groupChatAllowed,
    pending,
    RANK,
    isBusy,
    running,
    busyTurns,
    turnSignature,
    busySessions,
    clearRunning,
    busy,
  } = turnGuard
  const { groupRefs, groupEngagedRun, groupInterjects, groupMusts } = groups
  const activeBatches = new WeakMap<object, any>()

  function groupAuthorization(batch, chatId) {
    if (!batch.sceneScope) return {}
    const pendingBatch = pending.get(chatId)
    const neighbors = [pendingBatch, ...(pendingBatch?.following || [])].filter(
      (other) =>
        other &&
        other !== batch &&
        other.sceneScope === batch.sceneScope &&
        !other.chat.replyTo &&
        !batch.chat.replyTo &&
        other.firstAt <= batch.readyAt &&
        batch.firstAt <= other.readyAt,
    )
    const include = (target, source) => {
      target.otherSenders ??= new Set<string>()
      target.otherDirectSenders ??= new Set<string>()
      for (const uid of source.senders) target.otherSenders.add(uid)
      for (const row of source.groupEntries)
        if (row.direct && row.uid) target.otherDirectSenders.add(String(row.uid))
    }
    for (const other of neighbors) {
      include(batch, other)
      include(other, batch)
    }
    const requester = batch.directRequester
    const conflict =
      requester && [...(batch.otherDirectSenders || [])].some((uid) => uid !== requester.uid)
    return {
      authoritySenders: [
        ...new Set([...batch.senders, ...(batch.speakers || []), ...(batch.otherSenders || [])]),
      ],
      directRequester: conflict ? null : requester,
    }
  }

  function enqueue(
    chat,
    content,
    senderId,
    wantVoice,
    mode = 'must',
    extra: {
      source?: import('../../../sdk/aurabot.js').ToolSourceMessage
      messageId?: string
      userText?: string
      forwardCaption?: string
      privateMessage?: PrivateMessage
      groupEntry?: any
      turnNotes?: string[]
    } = {},
  ) {
    if (!groupChatAllowed(chat.chatId)) return
    const sceneId = extra.groupEntry?.scene?.sceneId
    const sceneScope = extra.groupEntry?.sceneScope
    const sameScene = (batch) => batch?.sceneId === sceneId && batch?.sceneScope === sceneScope
    let unsubmittedPrivate
    let interruptedGroup
    let submitted = false
    if (!chat.replyTo && isBusy(chat.chatId)) {
      const activeToken = busyTurns.get(chat.chatId)
      const canInterrupt =
        activeToken &&
        activeToken.interruptible !== false &&
        !activeToken.superseded &&
        (chat.kind === 'private' ||
          (sceneId
            ? activeToken.sceneScope === sceneScope &&
              ((extra.groupEntry.wake ?? extra.groupEntry.scene.kind === 'direct') ||
                (sameScene(activeToken) &&
                  extra.groupEntry.scene.kind === 'continue' &&
                  activeToken.replySenders?.has(String(senderId))))
            : activeToken.replySenders?.has(String(senderId)) || mode === 'must'))
      if (canInterrupt) {
        if (sceneScope && sameScene(activeToken)) {
          interruptedGroup = activeBatches.get(activeToken)
          submitted = busySessions.has(chat.chatId)
        }
        if (chat.kind === 'private' && !busySessions.has(chat.chatId))
          unsubmittedPrivate = activeBatches.get(activeToken)
        activeToken.superseded = true
        activeToken.interrupted = true
        try {
          activeToken.delivery?.abort()
        } catch {}
        cancelActiveTurn?.(chat.chatId)
        log.info?.(`${chat.chatId}：收到新消息，打断当前可打断思考并等待对方说完`)
      }
    }
    const head = pending.get(chat.chatId)
    const batches = head ? [head, ...(head.following || [])] : []
    const existing =
      !chat.replyTo && batches.find((batch) => !batch.chat.replyTo && sameScene(batch))
    const p = existing || {
      sceneId,
      sceneScope,
      sourceMessages: new Map(),
      runInContext: AsyncLocalStorage.snapshot(),
      chat,
      texts: [],
      queryTexts: [],
      utterances: new Map(),
      groupEntries: [],
      images: [],
      turnNotes: [],
      senders: new Set(),
      messageIds: new Set<string>(),
      wantVoice: false,
      timer: null,
      firstAt: Date.now(),
      mode,
      count: 0,
    }
    if (unsubmittedPrivate) {

      p.texts.unshift(...unsubmittedPrivate.texts)
      p.queryTexts.unshift(...unsubmittedPrivate.queryTexts)
      p.images = [...unsubmittedPrivate.images, ...p.images].slice(0, mediaLimits(getConfig().media).maxImages)
      p.turnNotes = [...new Set([...unsubmittedPrivate.turnNotes, ...p.turnNotes])]
      p.messageIds = new Set([...unsubmittedPrivate.messageIds, ...p.messageIds])
      p.sourceMessages = new Map([...unsubmittedPrivate.sourceMessages, ...p.sourceMessages])
      for (const uid of unsubmittedPrivate.senders) p.senders.add(uid)
      p.wantVoice ||= unsubmittedPrivate.wantVoice
      p.count += unsubmittedPrivate.count
    }
    if (interruptedGroup) {

      p.budgetCharged ||= interruptedGroup.budgetCharged
      p.previousImages = interruptedGroup.previousImages
      if (submitted) {
        p.previousImages = interruptedGroup.preparedImages
      } else {
        const entries = [...interruptedGroup.groupEntries, ...p.groupEntries]
        p.groupEntries = [...new Set(entries)].slice(-20)
        p.replayEntries = new Set([...(p.replayEntries || []), ...interruptedGroup.groupEntries])
        p.images = [...interruptedGroup.images, ...p.images].slice(
          0,
          mediaLimits(getConfig().media).maxImages,
        )
        for (const note of interruptedGroup.turnNotes)
          if (!p.turnNotes.includes(note)) p.turnNotes.push(note)
        for (const [mid, source] of interruptedGroup.sourceMessages)
          p.sourceMessages.set(mid, source)
        for (const mid of interruptedGroup.messageIds) p.messageIds.add(mid)
        for (const uid of interruptedGroup.senders) p.senders.add(uid)
        if ((RANK[interruptedGroup.mode] || 3) > (RANK[p.mode] || 3)) p.mode = interruptedGroup.mode
        p.wantVoice ||= interruptedGroup.wantVoice
        p.count += interruptedGroup.count
      }
    }
    if (extra.messageId && extra.messageId !== '0') p.messageIds.add(extra.messageId)
    if (extra.messageId && extra.messageId !== '0' && extra.source?.text)
      p.sourceMessages.set(extra.messageId, extra.source)
    if (extra.userText) p.queryTexts.push(extra.userText)
    for (const note of extra.turnNotes || []) {
      if (note && !p.turnNotes.includes(note)) p.turnNotes.push(note)
    }
    p.chat = chat
    if (extra.groupEntry) {
      p.groupEntries.push(extra.groupEntry)
      if (p.groupEntries.length > 20) p.groupEntries.shift()
    }
    p.count++
    if ((RANK[mode] || 3) > (RANK[p.mode] || 3)) p.mode = mode
    if (extra.privateMessage) p.texts.push(extra.privateMessage)
    for (const c of content) {
      if (c.type === 'text') p.texts.push(c.text)
      else if (c.type === 'image' && p.images.length < mediaLimits(getConfig().media).maxImages)
        p.images.push(c)
    }
    if (senderId) p.senders.add(String(senderId))
    p.wantVoice = p.wantVoice || wantVoice
    if (head && head !== p) {
      if (!existing) {

        if (mode === 'interject' && head.following?.length >= 4) return
        head.following ??= []
        head.following.push(p)
      }
    } else pending.set(chat.chatId, p)
    p.waiting = false
    if (chat.replyTo) {
      p.readyAt = Date.now()
      if (!head)
        void flush(chat.chatId).catch((error) => log.error('提交评论失败：', error.message))
      return
    }
    const received = Date.now()
    const latest = (extra.forwardCaption ?? extra.userText)?.trim() || ''
    if (sceneId) {
      const wait = extra.groupEntry.scene.waitMs
      const limit = p.firstAt + getConfig().chat.maxInputWaitSec * 1000
      const previous = p.utterances.get(senderId)
      if (!previous || extra.groupEntry.t >= previous.at)
        p.utterances.set(senderId, { at: extra.groupEntry.t, readyAt: extra.groupEntry.t + wait })
      p.readyAt = Math.min(
        limit,
        Math.max(...Array.from(p.utterances.values(), (part: any) => part.readyAt)),
      )
      scheduleGroup(chat.chatId, pending.get(chat.chatId))
      return
    }
    const previous = p.utterances.get(senderId)
    const text = [previous?.text, latest].filter(Boolean).join('\n').slice(-240)
    const shortFragment = /^\p{Script=Han}{1,4}$/u.test(latest)
    const shortRun = shortFragment ? (previous?.shortRun || 0) + 1 : 0
    const explicitEnding =
      /[。！？!?～~了啦吗呢吧呀嘛哦喔哟哈啊的]$/u.test(latest) ||
      /^(好的?|收到|谢谢|明白|可以|没错|嗯嗯?)$/u.test(latest)
    const incomplete = received + 15_000
    const fragmentRun = shortRun >= 3 && !explicitEnding
    const quietUntil = received + 5000

    const awaitingCaption = extra.forwardCaption !== undefined && !latest
    const state = { text, shortRun, readyAt: latest ? quietUntil : received }
    p.utterances.set(senderId, state)
    const current = () =>
      !isDisposed() && pending.get(chat.chatId) === p && p.utterances.get(senderId) === state
    const schedule = () => {
      clearTimeout(p.timer)
      const readyAt = Math.max(
        ...Array.from(p.utterances.values(), (part: typeof state) => part.readyAt),
      )
      const at = Math.min(p.firstAt + getConfig().chat.maxInputWaitSec * 1000, readyAt)
      p.timer = setTimeout(
        () => {
          if (!isDisposed() && pending.get(chat.chatId) === p)
            void flush(chat.chatId).catch((error) => log.error('提交聊天消息失败：', error.message))
        },
        Math.max(0, at - Date.now()),
      )
      p.timer.unref?.()
    }
    if (awaitingCaption || fragmentRun || isConversationLeadIn(latest)) {
      state.readyAt = incomplete
      schedule()
      return
    }
    schedule()
    if (!latest) return
    void (async () => {
      try {
        const score = await classify(text, current, getConfig().github)
        if (!current() || score === undefined) return
        const tail =
          previous && shortFragment && !explicitEnding && score >= 0.8
            ? await classify(latest, current, getConfig().github)
            : score
        if (!current() || tail === undefined) return
        state.readyAt = Math.min(score, tail) < 0.8 ? incomplete : quietUntil
        log.debug?.(`连发判断 ${chat.chatId}：完整度 ${Math.min(score, tail).toFixed(3)}`)
        if (
          state.readyAt <= Date.now() &&
          [...p.utterances.values()].every((part) => part.readyAt <= Date.now())
        ) {
          await flush(chat.chatId)
        } else schedule()
      } catch (error) {
        log.debug?.('完整性判断暂不可用：' + error.message)
      }
    })()
  }

  function scheduleGroup(chatId, head, flushReady = false) {
    clearTimeout(head.timer)
    let batch = head

    if (!head.chat.replyTo && head.following?.length) {
      const batches = [head, ...head.following]
      batch = batches.reduce((first, next) => (next.readyAt < first.readyAt ? next : first))
      if (batch !== head) {
        delete head.following
        batch.following = batches.filter((entry) => entry !== batch)
        pending.set(chatId, batch)
      }
    }
    const submit = () => {
      if (pending.get(chatId) === batch && !isDisposed())
        batch
          .runInContext(() => flush(chatId))
          .catch((error) => log.error('提交群聊失败：', error.message))
    }
    const wait = Math.max(0, batch.readyAt - Date.now())
    if (flushReady && !wait) {
      submit()
      return
    }
    batch.timer = setTimeout(submit, wait)
    batch.timer.unref?.()
  }

  function retainSessionMessages(chatId, p, content) {
    if (p.chat.kind === 'group') {
      p.retryContent = content
      p.retryArchiveMessages = p.archiveMessages
      p.retryQuery = p.query
      p.retrySpeakers = p.speakers
      p.retryRefs = groupRefs.get(p.chat.chatId) || {}
      p.images = []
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
          !batch.chat.replyTo && batch.sceneId === p.sceneId && batch.sceneScope === p.sceneScope,
      )
    p.following = batches.filter((batch) => batch !== next)
    if (next) {
      p.texts.push(...next.texts)
      p.queryTexts.push(...next.queryTexts)
      for (const [mid, source] of next.sourceMessages) p.sourceMessages.set(mid, source)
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
      p.wantVoice ||= next.wantVoice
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
      busyTurns.get(chatId)?.interruptible !== false
    ) {
      pending.delete(chatId)
      if (p.count > 1) log.info(`${chatId}：合并了 ${p.count} 条消息一起插给她`)
      const content: ContentBlock[] = [{ type: 'text', text: renderWindow(p.texts) }, ...p.images]
      const query = p.queryTexts.join('\n')
      const [first, ...rest] = [...p.senders]
      try {
        const token = busyTurns.get(chatId)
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
          retainSessionMessages(chatId, p, content)
          return
        }
        stats.bump('errors')
        log.error(`插话进 DSH 失败（${chatId}）：`, error.message)
      }
      return
    }

    if (isBusy(chatId)) {
      p.waiting = true
      return
    }
    const following = p.following?.shift()
    if (following) {
      following.following = p.following
      pending.set(chatId, following)
      following.waiting = true
    } else pending.delete(chatId)
    delete p.following
    if (p.count > 1) log.info(`${chatId}：合并了 ${p.count} 条消息一起交给她`)
    let content
    const turnToken = {
      signature: turnSignature(chatId),
      replyTo: p.chat.replyTo,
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
      interruptible: true,
      interrupted: false,
      delivery: new AbortController(),
    }
    busyTurns.set(chatId, turnToken)
    activeBatches.set(turnToken, p)
    busySessions.delete(chatId)
    clearRunning(chatId)
    busy.set(chatId, Date.now())
    try {
      if (p.chat.kind === 'group') {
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
            current: () => !turnToken.superseded && busyTurns.get(chatId) === turnToken,
          },
        )
        p.replayEntries = undefined
        if (isDisposed() || busyTurns.get(chatId) !== turnToken) return
        if (gp.speakers.length) lastSpeaker.set(chatId, [...p.senders].pop() || gp.speakers.at(-1))
        const freshContent = [{ type: 'text', text: gp.text }, ...p.images, ...(gp.images || [])]

        if (p.retryRefs)
          groupRefs.set(p.chat.chatId, { ...p.retryRefs, ...groupRefs.get(p.chat.chatId) })
        const retainedIds = new Set((p.retryArchiveMessages || []).map((message) => message.id))
        content = p.retryContent
          ? [...p.retryContent, ...(gp.freshCount ? freshContent : [])]
          : freshContent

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
      await pushToSession(p.chat, content, first, {
        wantVoice: p.wantVoice,
        extraSenders: rest,
        queryText: query,
        speakers: p.speakers,
        messageId: [...p.messageIds].at(-1),
        quoteIds:
          p.chat.kind === 'group'
            ? Object.values<{ mid: string }>(groupRefs.get(p.chat.chatId) || {}).map(
                (row) => row.mid,
              )
            : [...p.messageIds],
        turnNotes: p.turnNotes,
        turnToken,
        archiveMessages: p.archiveMessages,
        directRequester: p.directRequester,
        ...groupAuthorization(p, chatId),
      })
    } catch (error) {
      if (turnToken.superseded) {
        release(chatId, turnToken)
        return
      }
      if (isSessionBackoff(error)) {
        retainSessionMessages(chatId, p, content)
        busyTurns.delete(chatId)
        busySessions.delete(chatId)
        busy.delete(chatId)
        clearRunning(chatId)
        return
      }
      release(chatId, turnToken)
      stats.bump('errors')
      log.error(`转进 DSH 失败（${chatId}）：`, error.message)
    }
  }

  function release(chatId, owner?) {
    if (isDisposed()) return
    if (owner && typeof owner === 'object') {
      if (busyTurns.get(chatId) !== owner) return
    } else if (owner && busySessions.get(chatId) !== owner) return
    busy.delete(chatId)
    busySessions.delete(chatId)
    busyTurns.delete(chatId)
    clearRunning(chatId)
    const p = pending.get(chatId)
    if (p && p.waiting) {
      p.waiting = false
      if (p.sceneId || p.chat.replyTo) scheduleGroup(chatId, p, true)
      else flush(chatId).catch(() => {})
    }
  }

  return { enqueue, release }
}
