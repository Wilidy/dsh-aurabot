import { chatPolicy } from '../../../../src/core/module/context/chat-policy.ts'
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
import { defaultInputWait } from '../../../../src/chat/policy/room-settings.ts'

type PrivateMessage = { row: PromptMessageRow; body: Element[]; quote?: string }

const SUPPLEMENT_MS = 1500
const RETYPE_MS = 2000
const MAX_SUPPLEMENT_MS = 10_000
const INTERJECTION_MS = 15_000

function privatePace() {
  const windowSize = 12
  const samples = new Map<string, { last: number; gaps: number[] }>()
  return (key: string, now: number, baseMs: number, continuing: boolean) => {
    const old = samples.get(key)
    const gaps = old && now - old.last < 30 * 60_000 ? old.gaps : []
    if (old) {
      const gap = now - old.last
      if (continuing && gap >= 250 && gap <= 20_000) {
        gaps.push(gap)
        if (gaps.length > windowSize) gaps.shift()
      }
      samples.delete(key)
    }
    samples.set(key, { last: now, gaps })
    if (samples.size > 512) samples.delete(samples.keys().next().value!)
    if (gaps.length < 3) return 1
    const typical = [...gaps].sort((a, b) => a - b)[Math.floor((gaps.length - 1) * 0.75)]
    const target = Math.max(1000, Math.min(15_000, typical + 500))
    return 1 + (target / baseMs - 1) * (gaps.length / windowSize)
  }
}

function isCorrection(text: string) {
  const body = text.replace(/^(?:\s|@\S+\s*)+/u, '')
  return /^(?:不对|说错了|打错了|改成|更正|算了|取消|别(?:发|做|改|执行|继续)|停止|等一下|停一下)/u.test(
    body,
  )
}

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
  canSteer = () => false,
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
  const privateIds = new Map<string, number>()
  const pace = privatePace()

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

  function batchesFor(id: string) {
    const head = pending.get(id)
    return head ? [head, ...(head.following || [])] : []
  }

  function recall(chat, mid: string, text: string) {
    const id = chat.chatId
    const token = busyTurns.get(id)
    const current = activeBatches.get(token)
    const batch = batchesFor(id).find((row) => row.messageIds.has(mid))
    const target = batch || (token?.sourceIds?.includes(mid) ? current : null)
    if (!target || target.chat.replyTo) return false
    if (target.revoked.has(mid)) return true
    const author =
      target.sourceMessages.get(mid)?.userId ||
      token?.sourceMessages?.get(mid)?.userId ||
      target.groupEntries.find((row) => row.mid === mid)?.uid ||
      chat.userId
    const uid = String(author)
    if (chat.kind === 'private' && uid !== String(chat.userId)) return false
    target.sourceMessages.delete(mid)
    target.revoked.add(mid)
    if (token?.sourceIds?.includes(mid)) {
      token.sourceMessages.delete(mid)
      token.revoked.add(mid)
      token.toolsBlocked = true
    }
    target.runInContext(() =>
      enqueue(target.chat, [], uid, false, target.mode, {
        recall: { target, mid, text },
      }),
    )
    return true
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
      recall?: { target: any; mid: string; text: string }
    } = {},
  ) {
    if (!groupChatAllowed(chat.chatId)) return
    const id = chat.chatId
    const received = Date.now()
    const uid = String(senderId)
    const head = pending.get(id)
    const batches = batchesFor(id)
    const active = !chat.replyTo && isBusy(id) ? busyTurns.get(id) : null
    if (chat.kind === 'private' && extra.messageId && extra.messageId !== '0') {
      const key = JSON.stringify([id, uid, extra.messageId])
      const seen = privateIds.get(key)
      if (seen != null && received - seen < 120_000) return
      privateIds.set(key, received)
      if (privateIds.size > 1024) privateIds.delete(privateIds.keys().next().value!)
    }
    const signature = chatPolicy.getStore()?.signature
    const origin = activeBatches.get(active)
    const dispatching = active?.sent || active?.sending
    const preempt =
      active?.policy === signature && !dispatching && active?.sceneMode === 'interject' && mode === 'must' && !extra.recall
    if (preempt) {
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
    const existing =
      !chat.replyTo &&
      (replacement || batches.find((batch) => !batch.chat.replyTo && sameScene(batch)))
    const own = active?.policy === signature && active?.replySenders?.has(uid) && active.sceneScope === sceneScope
    const correction =
      !extra.recall &&
      own &&
      (replacement ||
        (active.recallBy === uid && received <= active.recallUntil) ||
        isCorrection(extra.userText || ''))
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
    const append = related && (extra.recall || stop || withinWindow)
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
      wantVoice: false,
      timer: null,
      firstAt: Date.now(),
      mode,
      count: 0,
    }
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
            void p.runInContext(() => flush(chat.chatId)).catch((error) => log.error('提交聊天消息失败：', error.message))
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
          !batch.chat.replyTo && batch.policy === p.policy && batch.sceneId === p.sceneId && batch.sceneScope === p.sceneScope,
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
    const following = p.following?.shift()
    if (following) {
      following.following = p.following
      pending.set(chatId, following)
      following.waiting = true
    } else pending.delete(chatId)
    delete p.following
    if (p.count > 1) log.info(`${chatId}：合并了 ${p.count} 条消息一起交给她`)
    let content
    const inputIds = new Set(p.messageIds)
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
          expires: p.mode === 'interject' ? p.firstAt + INTERJECTION_MS : 0,
          revoked: p.revoked,
          toolsBlocked: p.revoked.size > 0 && !p.sourceMessages.size,
          recallBy: p.recallBy,
          recallUntil: p.recallUntil,
          interrupted: false,
          delivery: new AbortController(),
        }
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
      if (turnToken.expires && Date.now() >= turnToken.expires) {
        log.debug?.(chatId + '：主动插话已过期')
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
      if (append && running.has(chatId)) {
        log.warn(chatId + '：追加消息未完成，等待本轮结束', error.message)
        if (!turnToken.steerId) {
          retainSessionMessages(chatId, p, content)
          p.waiting = true
        }
        return
      }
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
    } finally {
      if (append) {
        parent.steering = false
        if (parent.ended && !running.has(chatId)) release(chatId, parent)
      }
    }
  }

  function release(chatId, owner?) {
    if (isDisposed()) return
    if (owner && typeof owner === 'object') {
      if (busyTurns.get(chatId) !== owner) return
      if (owner.steering) {
        owner.ended = true
        return
      }
    } else if (owner && busySessions.get(chatId) !== owner) return
    busy.delete(chatId)
    busySessions.delete(chatId)
    busyTurns.delete(chatId)
    clearRunning(chatId)
    const p = pending.get(chatId)
    if (p && p.waiting) {
      p.waiting = false
      if (p.sceneId || p.chat.replyTo || p.readyAt > Date.now()) scheduleGroup(chatId, p, true)
      else p.runInContext(() => flush(chatId)).catch(() => {})
    }
  }

  return { enqueue, release, recall }
}
