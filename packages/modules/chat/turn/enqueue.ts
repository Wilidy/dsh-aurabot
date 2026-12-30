import { linkReceipt, recordStep } from '../../../../src/core/message/receipt.ts'
import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { type PromptMessageRow } from '../format/prompt-message.ts'
import type { Element } from '../../../../src/core/message/element/element.ts'
import { isConversationLeadIn } from './completeness.ts'
import { mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { defaultInputWait } from '../../../../src/chat/policy/room-settings.ts'

export type PrivateMessage = { row: PromptMessageRow; body: Element[]; quote?: string }

const SUPPLEMENT_MS = 1500
const RETYPE_MS = 2000
const MAX_SUPPLEMENT_MS = 10_000
function isCorrection(text: string) {
  const body = text.replace(/^(?:\s|@\S+\s*)+/u, '')
  return /^(?:不对|说错了|打错了|改成|更正|算了|取消|别(?:发|做|改|执行|继续)|停止|等一下|停一下)/u.test(
    body,
  )
}


export function createEnqueue({
  groupChatAllowed, pending, batchesFor, isBusy, busyTurns, privateIds, activeBatches,
  busySessions, running, log, getConfig, RANK, cancelActiveTurn, scheduleGroup, pace, isDisposed,
  classify,
}, links) {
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
      privateTopic?: 'sticker' | 'quote' | 'text'
      groupEntry?: any
      turnNotes?: string[]
      recall?: { target: any; mid: string; text: string }
    } = {},
  ) {
    if (!groupChatAllowed(chat.chatId)) return recordStep(chat, '当前群不允许聊天')
    const id = chat.chatId
    const received = Date.now()
    const uid = String(senderId)
    const head = pending.get(id)
    const batches = batchesFor(id)
    const active = !chat.replyTo && isBusy(id) ? busyTurns.get(id) : null
    if (chat.kind === 'private' && extra.messageId && extra.messageId !== '0') {
      const key = JSON.stringify([id, uid, extra.messageId])
      const seen = privateIds.get(key)
      if (seen != null && received - seen < 120_000) return recordStep(chat, '重复私聊已忽略')
      privateIds.set(key, received)
      if (privateIds.size > 1024) privateIds.delete(privateIds.keys().next().value!)
    }
    const signature = chatPolicy.getStore()?.signature
    const origin = activeBatches.get(active)
    const dispatching = active?.sent || active?.sending
    const preempt =
      active?.policy === signature && !dispatching && active?.sceneMode === 'interject' && mode === 'must' && !extra.recall
    if (preempt) {
      active.onDiscard?.('被直接呼叫抢占')
      active.blocked = active.toolsBlocked = true
      active.delivery?.abort()
    }
    const sceneScope = extra.recall?.target.sceneScope ?? extra.groupEntry?.sceneScope
    const replacement =
      !extra.recall &&
      batches.find(
        (row) =>
          row.policy === signature && row.sceneScope === sceneScope && row.recallBy === uid && received <= row.recallUntil,
      )
    const sceneId =
      replacement?.sceneId ?? extra.recall?.target.sceneId ?? extra.groupEntry?.scene?.sceneId
    const sameScene = (batch) => batch?.policy === signature && batch?.sceneId === sceneId && batch?.sceneScope === sceneScope
    let existing =
      !chat.replyTo &&
      (replacement || batches.find((batch) => !batch.chat.replyTo && !batch.deferredPrivate && sameScene(batch)))
    const own = active?.policy === signature && active?.replySenders?.has(uid) && active.sceneScope === sceneScope
    const correction =
      !extra.recall &&
      own &&
      (replacement ||
        (active.recallBy === uid && received <= active.recallUntil) ||
        (extra.privateTopic !== 'sticker' && isCorrection(extra.userText || '')))
    const related =
      active &&
      !preempt &&
      !active.superseded &&
      !active.replyTo &&
      (extra.recall
        ? extra.recall.target === origin || existing?.parent === active
        : own && (sameScene(active) || correction || extra.groupEntry?.wake))
    const chain = active?.chain
    const preparing = related && !busySessions.has(id)
    // A steer invalidates the current draft even before its inbox echo. Keep
    // unrelated reactions and historical threads in the ordinary pending queue
    // without touching the active version or consuming its one supplement.
    const held = extra.privateTopic && batches.find(
      batch => batch.deferredPrivate && sameScene(batch) && batch.senders.has(uid),
    )
    const replyId = extra.source?.replyId
    const separateTopic =
      extra.privateTopic === 'sticker' ||
      (extra.privateTopic === 'quote' && replyId && active?.sourceIds?.length && !active.sourceIds.includes(replyId)) ||
      (extra.privateTopic === 'text' && held?.texts.some(row => row.quote))
    const defer =
      separateTopic && extra.privateMessage && related && origin && !existing && !preparing && !correction &&
      (!dispatching || held) && !active.blocked && !active.review && !active.usedTool &&
      !active.steering && !active.steerId && !chain.appended
    if (defer) existing = held
    let unsubmittedPrivate
    let interruptedGroup
    let submitted = false
    const stop =
      related &&
      !preparing &&
      correction &&
      !chain.restarted &&
      !active.steering &&
      !active.steerId &&
      !active.usedTool &&
      !dispatching &&
      running.has(id)
    const withinWindow =
      related && !chain.appended && !dispatching && received - chain.started <= MAX_SUPPLEMENT_MS
    const append = !defer && related && (extra.recall || stop || withinWindow)
    if (append) {
      active.blocked = true
      active.version++
      if (extra.recall || correction) {
        active.toolsBlocked = true
        active.delivery?.abort()
      }
      if (preparing) active.superseded = true
      if (stop) {
        chain.restarted = true
        active.superseded = active.interrupted = true
        log.info?.(id + '：收到明确更正，重新思考 1/1')
      } else log.debug?.(id + (extra.recall ? '：撤回只更新消息状态' : '：合并本轮补充'))
      if (sceneScope && origin) {
        interruptedGroup = origin
        submitted = busySessions.has(id)
      }
      if (chat.kind === 'private' && preparing) unsubmittedPrivate = origin
    }
    const p = existing || {
      policy: signature,
      sceneId,
      sceneScope,
      revoked: new Set<string>(),
      updates: [],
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
      wantVoice: undefined,
      timer: null,
      firstAt: Date.now(),
      mode,
      count: 0,
    }
    recordStep(chat, '进入回复队列')
    linkReceipt(chat, p, true)
    if (append) {
      p.chain = chain
      p.parent = active
      p.version = active.version
      p.budgetCharged ||= origin?.budgetCharged
      for (const mid of active.revoked || []) p.revoked.add(mid)
    }
    if (extra.recall) {
      p.recallBy = uid
      p.recallUntil = received + RETYPE_MS
      p.revoked.add(extra.recall.mid)
      if (active && related) {
        active.recallBy = uid
        active.recallUntil = p.recallUntil
      }
      if (chat.kind === 'group') p.updates.push(extra.recall.text)
      else p.texts.push(extra.recall.text)
    }
    if (unsubmittedPrivate) {
      linkReceipt(unsubmittedPrivate, p, true)
      p.texts.unshift(...unsubmittedPrivate.texts)
      p.queryTexts.unshift(...unsubmittedPrivate.queryTexts)
      p.images = [...unsubmittedPrivate.images, ...p.images].slice(
        0,
        mediaLimits(getConfig().media).maxImages,
      )
      p.turnNotes = [...new Set([...unsubmittedPrivate.turnNotes, ...p.turnNotes])]
      p.messageIds = new Set([...unsubmittedPrivate.messageIds, ...p.messageIds])
      p.sourceMessages = new Map([...unsubmittedPrivate.sourceMessages, ...p.sourceMessages])
      for (const uid of unsubmittedPrivate.senders) p.senders.add(uid)
      p.wantVoice ??= unsubmittedPrivate.wantVoice
      p.count += unsubmittedPrivate.count
    }
    if (interruptedGroup) {
      p.budgetCharged ||= interruptedGroup.budgetCharged
      p.previousImages = interruptedGroup.previousImages
      if (submitted) {
        p.previousImages = interruptedGroup.preparedImages
      } else {
        linkReceipt(interruptedGroup, p, true)
        p.updates = [...new Set([...interruptedGroup.updates, ...p.updates])]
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
        p.wantVoice ??= interruptedGroup.wantVoice
        p.count += interruptedGroup.count
      }
    }
    if (extra.messageId && extra.messageId !== '0') {
      p.messageIds.add(extra.messageId)
      if (senderId && extra.source?.userId === uid && extra.forwardCaption !== '')
        p.sourceMessages.set(extra.messageId, extra.source)
    }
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
    const imageStart = p.images.length
    if (extra.privateMessage && !defer) p.texts.push(extra.privateMessage)
    for (const c of content) {
      if (c.type === 'text') p.texts.push(c.text)
      else if (c.type === 'image' && p.images.length < mediaLimits(getConfig().media).maxImages)
        p.images.push(c)
    }
    if (senderId) p.senders.add(String(senderId))
    if (!extra.recall && wantVoice !== undefined) p.wantVoice = wantVoice
    if (defer) {
      p.deferredPrivate = true
      p.texts.push({
        ...extra.privateMessage, userText: extra.userText, wantVoice,
        images: p.images.slice(imageStart), turnNotes: extra.turnNotes || [],
      })
    }
    if (head && head !== p) {
      if (!existing) {
        if (mode === 'interject' && head.following?.length >= 4) return recordStep(p, '插话队列已满')
        head.following ??= []
        head.following.push(p)
      }
    } else pending.set(chat.chatId, p)
    if (defer) {
      p.waiting = true
      p.readyAt = received
      return
    }
    p.waiting = false
    if (chat.replyTo) {
      p.readyAt = Date.now()
      if (!head)
        void links.flush(chat.chatId).catch((error) => log.error('提交评论失败：', error.message))
      return
    }
    if (stop) cancelActiveTurn?.(id)
    if (extra.recall || (append && !preparing) || replacement) {
      const limit = p.firstAt + Math.min(MAX_SUPPLEMENT_MS, getConfig().chat.maxInputWaitSec * 1000)
      const delay = extra.recall
        ? RETYPE_MS
        : Math.min(SUPPLEMENT_MS, extra.groupEntry?.scene.waitMs ?? SUPPLEMENT_MS)
      p.readyAt = Math.min(limit, received + delay)
      p.utterances.clear()
      scheduleGroup(id, pending.get(id))
      return
    }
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
    const wait = chat.kind === 'private' ? getConfig().chat.inputWait ?? defaultInputWait : defaultInputWait
    if (wait.mode === 'off') {
      p.utterances.clear()
      p.readyAt = received
      scheduleGroup(id, pending.get(id))
      return
    }
    const baseMs = wait.quietSec * 1000
    const previous = p.utterances.get(senderId)
    const scale = chat.kind === 'private' && wait.mode === 'adaptive' && latest
      ? pace(JSON.stringify([id, uid]), received, baseMs, Boolean(previous || (related && !dispatching)))
      : 1
    const text = [previous?.text, latest].filter(Boolean).join('\n').slice(-240)
    const shortFragment = /^\p{Script=Han}{1,4}$/u.test(latest)
    const shortRun = shortFragment ? (previous?.shortRun || 0) + 1 : 0
    const explicitEnding =
      /[。！？!?～~了啦吗呢吧呀嘛哦喔哟哈啊的]$/u.test(latest) ||
      /^(好的?|收到|谢谢|明白|可以|没错|嗯嗯?)$/u.test(latest)
    const incomplete = received + Math.max(1000, Math.min(30_000, Math.round(wait.incompleteSec * 1000 * scale)))
    const fragmentRun = shortRun >= 3 && !explicitEnding
    const quietUntil = received + Math.max(1000, Math.min(15_000, Math.round(baseMs * scale)))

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
      p.readyAt = at
      if (pending.get(chat.chatId) !== p) return
      p.timer = setTimeout(
        () => {
          if (!isDisposed() && pending.get(chat.chatId) === p)
            void p.runInContext(() => links.flush(chat.chatId)).catch((error) => log.error('提交聊天消息失败：', error.message))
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
          previous && shortFragment && !explicitEnding && score >= wait.threshold
            ? await classify(latest, current, getConfig().github)
            : score
        if (!current() || tail === undefined) return
        state.readyAt = Math.min(score, tail) < wait.threshold ? incomplete : quietUntil
        log.debug?.(`连发判断 ${chat.chatId}：完整度 ${Math.min(score, tail).toFixed(3)}`)
        if (
          state.readyAt <= Date.now() &&
          [...p.utterances.values()].every((part) => part.readyAt <= Date.now())
        ) {
          await links.flush(chat.chatId)
        } else schedule()
      } catch (error) {
        log.debug?.('完整性判断暂不可用：' + error.message)
      }
    })()
  }

  return { enqueue }
}
