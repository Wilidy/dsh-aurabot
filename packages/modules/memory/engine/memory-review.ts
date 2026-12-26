import { isSandboxRoom } from '../../../../src/core/config/owners.ts'
import { isPrivateRoom, isSharedRoom } from '../../../../src/core/bot/room.ts'
import { type ConsolidationState } from './consolidation-writes.ts'

export function createMemoryReview(deps: Record<string, any>, shared: ConsolidationState, {
  dayKey, EXTRACT_LINES, isIdleDone, eligibleLine, running, reserveBatch, markIdle, extractLines, deleteLogAndProgress,
}) {
  const { getConfig, load, save, hub, isSelf, hintCache, index, vector, buildAssoc, log } = deps
  function enabledForReview() {
    const cfg = getConfig()
    return (
      !shared.closed() &&
      cfg.enabled !== false &&
      !cfg.debug &&
      cfg.memory.enabled &&
      cfg.memory.dailyConsolidate !== false
    )
  }

  function recentBatch(chatId: string) {
    const state = load()
    const now = Date.now()
    const cfg = getConfig().memory
    const hours = isPrivateRoom(chatId) && cfg.shortTerm !== false ? (cfg.shortTermHours ?? 2) : 24
    const since = now - hours * 3600_000
    const first = dayKey(new Date(since))
    const today = dayKey(new Date(now))
    const batch: { day: string; index: number; line: Record<string, any> }[] = []
    for (const day of hub
      .chatLogDays()
      .filter((d) => d >= first && d <= today)
      .sort()
      .reverse()) {
      const rows = hub.chatLogOf(day)
      const progress = state.processed?.[day]
      let start = progress?.offset || 0
      let skip = progress?.chats?.[chatId] || 0
      while (skip && start < progress.end && start < rows.length) {
        if (rows[start].chatId === chatId) skip--
        start++
      }
      start = Math.max(start, progress?.attempted?.[chatId] || 0)
      for (let index = rows.length - 1; index >= start && batch.length < EXTRACT_LINES; index--) {
        const line = rows[index]
        if (
          line.chatId !== chatId ||
          line.t < since ||
          line.t > now ||
          line.who === 'bot' ||
          isSelf(line.uid) ||
          isIdleDone(progress, index) ||
          !eligibleLine(chatId, line, state)
        )
          continue
        batch.push({ day, index, line: { ...line } })
      }
      if (batch.length === EXTRACT_LINES || progress?.attempted?.[chatId]) break
    }
    return batch.reverse()
  }

  let scanned = ''
  function pendingReview() {
    const cfg = getConfig().memory
    const state = load()
    const now = Date.now()
    const today = dayKey()
    if (!cfg.reviewFallback || !cfg.extractDailyBatches ||
        (state.extractBatches?.day === today && state.extractBatches.count >= cfg.extractDailyBatches) ||
        now - Math.max(state.lastConsolidate?.at || 0, state.reviewAttemptAt || 0) < 6 * 3600_000)
      return
    const revision = hub.chatLogRevision?.()
    const stamp = JSON.stringify([revision, shared.forgetVersion(), today])
    if (revision != null && scanned === stamp) return
    const since = now - 24 * 3600_000
    const first = dayKey(new Date(since))
    const groups = new Map<string, ReturnType<typeof recentBatch>>()
    for (const day of hub.chatLogDays().filter(d => d >= first && d <= today).sort()) {
      const rows = hub.chatLogOf(day)
      const progress = state.processed?.[day]
      const skip = new Map<string, number>()
      for (let index = progress?.offset || 0; index < rows.length; index++) {
        const line = rows[index]
        const id = line.chatId
        if (index < progress?.end && progress.chats?.[id]) {
          const n = skip.get(id) ?? progress.chats[id]
          if (n > 0) {
            skip.set(id, n - 1)
            continue
          }
        }
        if (line.t < since || !(line.t <= now) || line.who === 'bot' || isSelf(line.uid) ||
            index < (progress?.attempted?.[id] || 0) || isIdleDone(progress, index) ||
            (!isPrivateRoom(id) && !isSharedRoom(id)) || isSandboxRoom(id) || !eligibleLine(id, line, state)) continue
        const batch = groups.get(id) ?? []
        if (!batch.length) groups.set(id, batch)
        if (batch.length < EXTRACT_LINES) batch.push({ day, index, line: { ...line } })
      }
    }
    const selected = [...groups.values()].filter(batch => batch.length >= 50)
      .sort((a, b) => a[0].line.t - b[0].line.t)[0]
    if (!selected) scanned = stamp
    return selected
  }

  async function organizeMemory(chatId: string) {
    return review(chatId, false)
  }

  async function review(chatId: string, fallback: boolean) {
    if (isSandboxRoom(chatId) || !enabledForReview() || (!fallback && !(isPrivateRoom(chatId) || isSharedRoom(chatId))))
      return { ok: false, message: '当前会话未开启自主整理' }
    if (running.busy) return { ok: false, message: '已有整理任务，本轮无需重试' }
    running.busy = true
    try {
      await hub.ensureChatLog?.()
      shared.refresh?.()
      const version = shared.forgetVersion()
      const batch = fallback ? pendingReview() : recentBatch(chatId)
      if (!batch?.length) return { ok: true, message: '没有需要整理的新发言' }
      if (fallback) chatId = batch[0].line.chatId
      if (deps.modelReady && !(await deps.modelReady()))
        return { ok: false, message: '整理模型暂不可用，本轮无需重试' }
      const byDay = Map.groupBy(batch, (row) => row.day)
      const valid = () => enabledForReview() && (!fallback || getConfig().memory.reviewFallback) && version === shared.forgetVersion()
      if (!valid()) return { ok: false, message: '记忆设置或聊天内容已变化' }
      shared.refresh?.()
      const reserved = await reserveBatch('extract', (state) => {
        if (fallback && Date.now() - Math.max(state.reviewAttemptAt || 0, state.lastConsolidate?.at || 0) < 6 * 3600_000)
          throw Error('已有其他任务整理了记忆')
        state.reviewAttemptAt = Date.now()
        state.processed ??= {}
        for (const [day, entries] of byDay) {
          const saved = state.processed[day]
          const progress =
            saved && typeof saved === 'object' ? saved : { offset: 0, end: 0, chats: {} }
          if (progress.attempted?.[chatId] > entries[0].index || progress.offset > entries[0].index)
            throw Error('本批已有处理记录')
          progress.attempted = { ...progress.attempted, [chatId]: entries.at(-1).index + 1 }
          state.processed[day] = progress
        }
      })
      if (!reserved) return { ok: false, message: '今天的整理批次已用完' }
      if (!valid()) return { ok: false, message: '记忆设置或聊天内容已变化' }
      const checkpoint = (added = 0) => {
        const state = load()
        state.lastConsolidate = {
          day: dayKey(),
          at: Date.now(),
          added,
          days: byDay.size,
          autonomous: true,
          fallback,
        }
        for (const [day, entries] of byDay) {
          const current = hub.chatLogOf(day)
          const stale = entries.some(({ index, line }) => {
            const row = current[index]
            return (
              !row ||
              row.forgottenAt ||
              row.chatId !== chatId ||
              row.uid !== line.uid ||
              row.text !== line.text
            )
          })
          if (!valid() || stale) throw Error('聊天内容已变化，已放弃本次整理')
          const progress = state.processed[day]
          progress.idle = markIdle(
            progress,
            entries.map((row) => row.index),
          )
        }
        save(state)
      }
      const result = await extractLines(
        chatId,
        batch.map((row) => row.line),
        checkpoint,
        true,
      )
      if (!result.ok) return { ok: false, message: '本次整理失败，保留原记录，本轮无需重试' }
      return { ok: true, added: result.added, message: '已整理当前会话的新发言' }
    } finally {
      running.busy = false
      hintCache.tail = null
    }
  }

  let tickBusy = false
  async function tick() {
    const { debug, memory: cfg } = getConfig()
    if (debug || !cfg.enabled || tickBusy || running.busy || shared.closed()) return
    tickBusy = true
    try {
      if (cfg.vector?.enabled) {
        const indexed = () => index().docs.map((d) => d.it)
        try {
          await vector.sync(indexed(), indexed)
          if (running.busy || shared.closed()) return
          shared.refresh?.()
          await buildAssoc()
        } catch {
          log.debug?.('向量索引同步失败，稍后再试')
        }
      }
      const days = Number(cfg.keepChatlogDays)
      if (cfg.gistEnabled !== false || !(days > 0) || running.busy) return
      const cutoff = dayKey(new Date(Date.now() - days * 86400_000))
      for (const day of hub.chatLogDays() || []) {
        if (day < cutoff && !running.busy) await deleteLogAndProgress(day)
      }
    } finally {
      tickBusy = false
    }
  }

  async function catchUp() {
    if (!enabledForReview() || !getConfig().memory.reviewFallback || running.busy || tickBusy) return
    return review('', true)
  }

  return { organizeMemory, tick, catchUp }
}
