import { createEnqueue } from './enqueue.ts'
import { createFlush } from './flush.ts'
import { completionScore } from './completeness.ts'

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

  function takeBatch(id: string, batch) {
    const head = pending.get(id)
    if (head !== batch) {
      head.following = head.following.filter(row => row !== batch)
      return
    }
    const next = batch.following?.shift()
    if (next) {
      next.following = batch.following
      pending.set(id, next)
      next.waiting = true
    } else pending.delete(id)
    delete batch.following
    return next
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
    if (batch?.deferredPrivate) {
      // This input has never reached the model. Remove its own attachments and
      // notes without retracting either the running reply or the other inputs.
      batch.messageIds.delete(mid)
      const rows = batch.texts.filter(row => row.row.mid !== mid)
      batch.count = rows.length
      if (rows.length) {
        batch.texts = rows
        batch.images = rows.flatMap(row => row.images)
        batch.queryTexts = rows.map(row => row.userText).filter(Boolean)
        batch.turnNotes = [...new Set(rows.flatMap(row => row.turnNotes))]
        batch.wantVoice = rows.findLast(row => row.wantVoice !== undefined)?.wantVoice
      } else {
        clearTimeout(batch.timer)
        const next = takeBatch(id, batch)
        if (next) scheduleGroup(id, next)
      }
      return 'queued'
    }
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

  const { enqueue } = createEnqueue({
    groupChatAllowed, pending, batchesFor, isBusy, busyTurns, privateIds, activeBatches,
    busySessions, running, log, getConfig, RANK, cancelActiveTurn, scheduleGroup, pace, isDisposed,
    classify,
  }, { get flush() { return flush } })
  function scheduleGroup(chatId, head, flushReady = false) {
    clearTimeout(head.timer)
    let batch = head

    if (!head.chat.replyTo && head.following?.length) {
      const batches = [head, ...head.following]
      // A correction or recall aimed at the running turn goes before a parked topic.
      batch = (batches.some(row => row.deferredPrivate) && batches.find(row => row.parent)) ||
        batches.reduce((first, next) => (next.readyAt < first.readyAt ? next : first))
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

  const { flush } = createFlush({
    groupRefs, pending, getConfig, RANK, isDisposed, groupChatAllowed, isBusy, running, busyTurns,
    log, pushToSession, stats, canSteer, turnSignature, activeBatches, busySessions, clearRunning,
    busy, release, groups, groupMusts, groupInterjects, groupEngagedRun, groupPrompt, lastSpeaker,
    groupAuthorization, takeBatch,
  })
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

  turnGuard.setTimeoutRelease?.(release)
  return { enqueue, release, recall }
}
