import { isPrivateRoom } from '../../../../src/core/bot/room.ts'
import { createHash } from 'node:crypto'
import { selfName } from '../../../../src/persona/personas.ts'
import type { ConsolidateOptions } from './types.ts'
import { isCurrent, shouldForget, RETENTION_BASE } from './query/query.ts'
import { createExtraction } from './extract.ts'
import { createCompression } from './compress.ts'
import { createProfileMaintenance } from './consolidate-profiles.ts'
import { createMemoryReview } from './memory-review.ts'
import { type ConsolidationState, createConsolidationWrites } from './consolidation-writes.ts'

export const EXTRACT_LIMIT = 12

export function createConsolidation(deps: Record<string, any>, shared: ConsolidationState) {
  const {
    isSelf,
    hintCache,
    storage,
    load,
    save,
    remembers,
    rememberedItem,
    rememberedRow,
    canProfile,
    add,
    update,
    invalidateProfile,
    revise,
    invalidate,
    personTags,
    putRelation,
    gists,
    viaOf,
    buildProfile,
    reflect,
    generate,
    getConfig,
    hub,
    log,
    selfIds,
  } = deps
  const { shortTermFresh } = deps

  const { persist, flush } = createConsolidationWrites(shared, log)
  const { extractLines, eligibleLine } = createExtraction({
    persist,
    flush,
    shortTermOf: deps.shortTermOf,
    inferBot: deps.inferBot,
    syncCard: deps.syncCard,
    shared,
    isSelf,
    load,
    save,
    remembers,
    rememberedItem,
    rememberedRow,
    canProfile,
    add,
    update,
    revise,
    invalidate,
    personTags,
    putRelation,
    reflect,
    generate,
    getConfig,
    hub,
    log,
    selfIds,
    dayKey: (...args) => dayKey(...args),
  })
  function dayKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const EXTRACT_LINES = 80
  const EXTRACT_WINDOW = 240
  const BAD_BATCH_LIMIT = 3

  async function recordBatchFailure(key, result) {
    const streak = await persist(() => {
      const state = load()
      const previous = state.badBatches?.[key]
      if (!result.formatError) {
        if (previous !== undefined) {
          delete state.badBatches[key]
          save(state)
        }
        return 0
      }
      const next = (previous?.formatErrors || 0) + 1
      if (next < BAD_BATCH_LIMIT) {
        state.badBatches ??= {}
        state.badBatches[key] = { formatErrors: next }
        save(state)
      }
      return next
    })
    if (!streak) throw new Error(result.message || '提炼记忆失败')
    if (streak < BAD_BATCH_LIMIT) throw new Error(result.message)
    return streak
  }

  function extractRank(chatId, pendingLines, lastAt = 0) {
    return [
      isPrivateRoom(String(chatId)) ? 0 : 1,
      Number(pendingLines) || 0,
      Number(lastAt) || 0,
      String(chatId),
    ]
  }
  function compareExtractRank(a, b) {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]
    return a[3].localeCompare(b[3])
  }

  function isIdleDone(progress, i) {
    return (progress?.idle || []).some(([start, end]) => i >= start && i < end)
  }
  function markIdle(progress, indices) {
    const ranges = [...(progress.idle || []), ...indices.map((i) => [i, i + 1])].sort(
      (a, b) => a[0] - b[0],
    )
    const merged = []
    for (const [start, end] of ranges) {
      if (end <= (progress.offset || 0)) continue
      const last = merged.at(-1)
      if (last && start <= last[1]) last[1] = Math.max(last[1], end)
      else merged.push([Math.max(start, progress.offset || 0), end])
    }
    return merged
  }

  function extractionStale(day, indices, version) {
    if (version !== shared.forgetVersion()) return true
    const current = hub.chatLogOf(day)
    return indices.some((i) => !current[i] || current[i].forgottenAt)
  }

  let batchBlocked = false
  function takeBatch(kind = 'extract', reserve?: (state) => void) {
    const s = load()
    const today = dayKey()
    const used = s.extractBatches?.day === today ? s.extractBatches.count : 0
    const gistUsed = s.gistBatches?.day === today ? s.gistBatches.count : 0
    const cfg = getConfig().memory
    if (
      used >= (cfg.extractDailyBatches ?? 24) ||
      (kind === 'gist' && gistUsed >= (cfg.gistDailyBatches ?? 6))
    ) {
      batchBlocked = true
      return false
    }
    s.extractBatches = { day: today, count: used + 1 }
    if (kind === 'gist') s.gistBatches = { day: today, count: gistUsed + 1 }
    reserve?.(s)
    save(s)
    return true
  }
  async function reserveBatch(kind = 'extract', reserve?: (state) => void) {
    return persist(() => takeBatch(kind, reserve))
  }

  const digest = (value) =>
    createHash('sha256')
      .update(JSON.stringify(value) ?? 'null')
      .digest('hex')
  async function deleteLogAndProgress(day) {
    if (shared.closed()) return false
    await storage.checkpoint?.()
    await hub.deleteChatLog(day)
    if ((hub.chatLogDays() || []).includes(day)) return false
    const state = load()
    if (state.processed) delete state.processed[day]
    if (state.gistDone) delete state.gistDone[day]
    if (state.gistParts) delete state.gistParts[day]
    save(state)
    return true
  }
  function chatSignature(rows) {
    const { owners, ownerName } = getConfig()
    return digest({ rows, owners, ownerName, self: selfIds(), selfName: selfName(getConfig()) })
  }
  function currentChat(day, chatId, signature, version) {
    return (
      getConfig().memory.gistEnabled !== false &&
      version === shared.forgetVersion() &&
      chatSignature(hub.chatLogOf(day).filter((l) => l.chatId === chatId)) === signature
    )
  }

  const { safeGistText, compressChatlog, compressOld, refreshProfiles, compressDetails } =
    createCompression({
      shared,
      load,
      save,
      rememberedItem,
      rememberedRow,
      add,
      invalidateProfile,
      gists,
      viaOf,
      buildProfile,
      generate,
      getConfig,
      log,
      EXTRACT_LINES,
      takeBatch: reserveBatch,
      digest,
      chatSignature,
      currentChat,
    })
  const { mergeGroups, learnSelfStyle } = createProfileMaintenance(deps, shared)
  const running = { busy: false }
  const { organizeMemory, tick, catchUp } = createMemoryReview(deps, shared, {
    dayKey, EXTRACT_LINES, isIdleDone, eligibleLine, running, reserveBatch, markIdle, extractLines, deleteLogAndProgress,
  })
  async function consolidate(o: ConsolidateOptions = {}) {
    if (running.busy) return { ok: false, message: '正在整理中' }
    running.busy = true
    const today = dayKey()
    const startedAt = Date.now()
    let added = 0
    let insights = 0
    let days = 0
    let profiles = 0
    let batches = 0
    let budgetExhausted = false
    let compressionPending = false
    batchBlocked = false
    try {
      await hub?.refreshFriends?.()
      if (typeof hub?.ensureChatLog === 'function') await hub.ensureChatLog()
      else if (typeof hub?.readChatLog === 'function') await hub.readChatLog(today)
      shared.refresh?.()
      for (const day of hub.chatLogDays()) {
        if (day > today || (day === today && !o.includeToday)) continue
        const snapshotVersion = shared.forgetVersion()
        const all = structuredClone(hub.chatLogOf(day))
        const saved = (load().processed || {})[day]

        let done = saved && typeof saved === 'object' ? saved.offset : 0
        let progress = saved && typeof saved === 'object' ? saved : 0
        if (saved != null && typeof saved !== 'object')
          log.info(`${day}：旧版整理进度无法区分漏掉的内容，从头补提炼`)
        while (done < all.length) {
          if (typeof progress === 'number' || progress.end <= progress.offset)
            progress = {
              offset: done,
              end: Math.min(all.length, done + EXTRACT_WINDOW),
              chats: {},
              idle: progress?.idle || [],
              attempted: progress?.attempted,
            }
          const byChat = new Map()
          for (let i = progress.offset; i < progress.end; i++) {
            const l = all[i]
            if (String(l.chatId).startsWith('system:')) continue
            if (!byChat.has(l.chatId)) byChat.set(l.chatId, [])
            byChat.get(l.chatId).push({ line: l, index: i })
          }
          let stopped = false

          const byChatOrdered = [...byChat.entries()].sort((a, b) =>
            compareExtractRank(
              extractRank(a[0], a[1].length, a[1].at(-1)?.line?.t),
              extractRank(b[0], b[1].length, b[1].at(-1)?.line?.t),
            ),
          )
          for (const [chatId, lines] of byChatOrdered) {
            let n = progress.chats[chatId] || 0
            while (n < lines.length) {
              if (snapshotVersion !== shared.forgetVersion())
                throw new Error('聊天中有新的忘记请求，稍后重新提炼')
              while (
                n < lines.length &&
                (lines[n].line.forgottenAt || isIdleDone(progress, lines[n].index))
              )
                n++
              if (n >= lines.length) break
              if (batches >= EXTRACT_LIMIT) {
                stopped = true
                break
              }

              if (o.background && hub.busy?.()) {
                return { ok: true, incomplete: true, added, insights, days, profiles }
              }
              if (!(await reserveBatch())) {
                stopped = true
                budgetExhausted = true
                break
              }
              if (snapshotVersion !== shared.forgetVersion() || shared.closed())
                throw Error('整理期间记忆状态已变化，已停止本次整理')
              const part = []
              let end = n
              while (end < lines.length && part.length < EXTRACT_LINES) {
                const entry = lines[end]
                if (!entry.line.forgottenAt && !isIdleDone(progress, entry.index)) part.push(entry)
                end++
              }
              const version = shared.forgetVersion()
              const key = `${day}:${chatId}:${part[0].index}`
              const r = await extractLines(
                chatId,
                part.map((x) => x.line),
                () => {
                  if (
                    extractionStale(
                      day,
                      part.filter((x) => !x.line.forgottenAt).map((x) => x.index),
                      version,
                    )
                  )
                    throw new Error('聊天中有新的忘记请求，稍后重新提炼')
                  const s = load()
                  if (s.badBatches) delete s.badBatches[key]
                  s.processed = s.processed || {}
                  s.processed[day] = { ...progress, chats: { ...progress.chats, [chatId]: end } }
                  save(s)
                },
              )
              if (!r.ok) {
                const fails = await recordBatchFailure(key, r)
                log.warn(
                  `${chatId} 第 ${n} 行起的 ${part.length} 行连续 ${fails} 次提炼不出来，跳过（流水还在）`,
                )
                await persist(() => {
                  const s = load()
                  if (s.badBatches) delete s.badBatches[key]
                  s.processed = s.processed || {}
                  s.processed[day] = { ...progress, chats: { ...progress.chats, [chatId]: end } }
                  save(s)
                })
              }
              added += r.added || 0
              insights += r.insights ? 1 : 0
              batches++
              n = end
              progress.chats[chatId] = n
            }
            if (stopped) break
          }
          if (stopped) break
          done = progress.end
          progress = {
            offset: done,
            end: done,
            chats: {},
            idle: markIdle({ ...progress, offset: done }, []),
            attempted: progress.attempted,
          }
          const finished = progress
          await persist(() => {
            const s = load()
            s.processed = s.processed || {}
            s.processed[day] = finished
            save(s)
          })
        }

        const keepDays = Number(getConfig().memory.keepChatlogDays)
        const expire = keepDays >= 0 && day < dayKey(new Date(Date.now() - keepDays * 86400_000))
        if (
          day < today &&
          done === all.length &&
          digest(hub.chatLogOf(day)) === digest(all) &&
          (keepDays === 0 || expire)
        ) {
          const ready =
            getConfig().memory.gistEnabled === false || (await compressChatlog(day, all))
          if (
            !ready ||
            digest(hub.chatLogOf(day)) !== digest(all) ||
            !(await deleteLogAndProgress(day))
          ) {
            compressionPending = true
            if (batchBlocked) budgetExhausted = true
          }
        }
        days++
        if (batches >= EXTRACT_LIMIT || budgetExhausted || compressionPending) break
      }
      if (!(await compressOld())) {
        compressionPending = true
        if (batchBlocked) budgetExhausted = true
      }
      if (days) await learnSelfStyle()
      profiles = await refreshProfiles(startedAt)

      try {
        await mergeGroups()
      } catch (error) {
        log.warn('合并记忆出错：', error.message)
      }

      let compressed = 0
      try {
        const cr = await compressDetails()
        compressed = cr.created
      } catch (error) {
        log.warn('压缩记忆出错：', error.message)
      }
      const s = load()

      const before = s.items.length
      for (const [qq, state] of Object.entries(s.shortTerm || {}))
        if (!shortTermFresh(state)) delete s.shortTerm[qq]

      s.items = s.items.filter((m) =>
        m.manualLock ||
        (isCurrent(m) && Number.isInteger(m.tier) && Number(m.tier) >= 0 && Number(m.tier) <= 3)
          ? true
          : !shouldForget(
              m,
              Date.now(),
              getConfig().memory.eventExpireDays ?? 90,
              getConfig().memory.retentionBase ?? RETENTION_BASE,
            ),
      )
      const forgot = before - s.items.length
      if (forgot) s.rev = (s.rev || 0) + 1
      s.lastConsolidate = {
        day: today,
        at: Date.now(),
        added,
        insights,
        days,
        forgot,
        profiles,
        compressed,
      }
      save(s)
      log.info(
        `整理临时记忆：处理了 ${days} 天，新增或更新 ${added} 条长期记忆，更新了 ${insights} 份相处经验、${profiles} 份人物小档案${forgot ? `，忘掉 ${forgot} 条不重要的旧记忆` : ''}${compressed ? `，压缩出 ${compressed} 条长期印象` : ''}`,
      )
      const noNewLogs =
        days === 0 &&
        batches === 0 &&
        added === 0 &&
        insights === 0 &&
        profiles === 0 &&
        forgot === 0 &&
        compressed === 0
      const summaryMessage = noNewLogs
        ? '目前还没有新的未整理聊天记录'
        : `整理好了：新增或更新 ${added} 条记忆，更新 ${insights} 份相处经验、${profiles} 份人物小档案${forgot ? `，忘掉 ${forgot} 条旧的` : ''}${compressed ? `，压缩出 ${compressed} 条长期印象` : ''}`
      return {
        ok: true,
        added,
        insights,
        days,
        forgot,
        profiles,
        compressed,
        budgetExhausted,
        incomplete: batches >= EXTRACT_LIMIT || compressionPending,
        message: summaryMessage,
      }
    } catch (error) {
      log.warn('整理临时记忆失败：', error.message)
      return { ok: false, message: error.message }
    } finally {
      hintCache.tail = null
      running.busy = false
    }
  }

  return { dayKey, isIdleDone, safeGistText, compressDetails, consolidate, organizeMemory, catchUp, tick }
}

export { type ConsolidationState, CONFLICT_RETRIES } from './consolidation-writes.ts'
