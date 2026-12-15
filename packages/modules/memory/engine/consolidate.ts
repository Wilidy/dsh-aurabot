import { isPrivateRoom, isSharedRoom } from '../../../../src/core/bot/room.ts'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { selfName } from '../../../../src/persona/personas.ts'
import { isFactTier, isPermanentTier } from './query/rules.ts'
import type { ConsolidateOptions } from './types.ts'
import { isCurrent, shouldForget, RETENTION_BASE, COMPRESS } from './query/query.ts'
import { isMemoryConflict } from './store/store.ts'

export const EXTRACT_LIMIT = 12

export interface ConsolidationState {
  forgetVersion(): number
  closed(): boolean
  begin(): void
  commit(): void
  end(): void
  /** 立刻提交当前操作里攒下的改动（没有事务存储时可省略）。 */
  checkpoint?(): Promise<void>
  /** 冲突后丢掉未提交的改动，改读最新已提交的状态。 */
  refresh?(): void
}

/** 冲突时只重放写入、不重跑模型的最多次数。 */
export const CONFLICT_RETRIES = 4

import { createExtraction } from './extract.ts'
import { createCompression } from './compress.ts'
export function createConsolidation(deps: Record<string, any>, shared: ConsolidationState) {
  const {
    isSelf,
    hintCache,
    vector,
    storage,
    load,
    save,
    index,
    remembers,
    rememberedItem,
    rememberedRow,
    canProfile,
    profileKey,
    add,
    update,
    invalidateProfile,
    revise,
    invalidate,
    buildAssoc,
    styleOf,
    setStyle,
    personTags,
    putRelation,
    chats,
    gists,
    viaOf,
    buildProfile,
    reflect,
    list,
    generate,
    getConfig,
    hub,
    log,
    selfIds,
  } = deps
  const shortTermFresh = (state, now?) => deps.shortTermFresh(state, now)
  const updateShortTerms = (...args) => deps.updateShortTerms(...args)

  /**
   * 把之前攒在当前操作里的改动先提交掉；撞上冲突就丢掉它们、改读最新状态。
   * 返回 false 表示有改动因为冲突没能保存。
   */
  async function flush() {
    if (!shared.checkpoint) return true
    try {
      await shared.checkpoint()
      return true
    } catch (error) {
      if (!isMemoryConflict(error)) throw error
      shared.refresh?.()
      log.debug?.('后台整理有一部分改动和别的操作冲突，已丢弃，按最新记忆继续')
      return false
    }
  }

  /**
   * 立刻把 apply 做的改动单独落盘。冲突时读最新状态再重放 apply（apply 必须是同步、可重放的，
   * 不能在里面调模型），所以模型的结果不会因为别的操作先写了记忆就白跑一遍。
   */
  async function persist<T>(apply: () => T): Promise<T> {
    if (!shared.checkpoint) return apply()
    await flush()
    for (let attempt = 0; ; attempt++) {
      const value = apply()
      try {
        await shared.checkpoint()
        return value
      } catch (error) {
        shared.refresh?.()
        if (!isMemoryConflict(error) || attempt >= CONFLICT_RETRIES) throw error
      }
    }
  }

  const { extractLines } = createExtraction({
    persist,
    flush,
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
    return indices.some((i) => current[i]?.forgottenAt)
  }

  let batchBlocked = false
  function takeBatch(kind = 'extract') {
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
    save(s)
    return true
  }
  /** 先把这一批的预算扣掉并落盘，再去调模型。 */
  // 计数落盘成功之后才算拿到这一批；冲突时基于最新计数重扣一次，重试用尽就直接放弃这一批。
  // 这样就算写入一直冲突，也不会出现「模型调用了、计数却没扣」的情况。
  async function reserveBatch(kind = 'extract') {
    return persist(() => takeBatch(kind))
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
  let busy = false
  let failures = 0
  let retryAt = 0

  let turnYieldLogged = false

  function turnInProgress() {
    try {
      return hub?.busy?.() === true
    } catch {
      return false
    }
  }
  function noteTurnYield() {
    if (!turnYieldLogged) {
      log.debug?.('她有回合正在进行：后台提炼先让路，等空闲再继续（进度已保存，不会丢）')
      turnYieldLogged = true
    }
  }

  async function consolidate(o: ConsolidateOptions = {}) {
    if (busy) return { ok: false, message: '正在整理中' }
    busy = true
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

              if (o.background && turnInProgress()) {
                noteTurnYield()
                stopped = true
                break
              }
              if (!(await reserveBatch())) {
                stopped = true
                budgetExhausted = true
                break
              }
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
        isCurrent(m) && Number.isInteger(m.tier) && Number(m.tier) >= 0 && Number(m.tier) <= 3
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
      busy = false
    }
  }

  async function mergeGroups() {
    const version = shared.forgetVersion()
    const cfg = getConfig()
    if (!cfg.memory?.mergeGroups) return { groups: 0, calls: 0, merged: 0 }
    const list = load().items.filter(
      (m) => rememberedItem(m) && isCurrent(m) && m.kind !== 'seen' && m.source !== 'abstract',
    )
    const by = new Map()
    for (const m of list) {
      const k =
        m.scope === 'group'
          ? `group:${m.chatId}:${m.status || 'fact'}`
          : `${m.chatId || '(无来源)'}:${m.about || '(通用)'}:${m.status || 'fact'}`
      if (!by.has(k)) by.set(k, [])
      by.get(k).push(m)
    }
    let groups = 0,
      calls = 0,
      merged = 0
    for (const [who, items] of by) {
      const soft = items.filter(
        (m) =>
          !isFactTier(m.tier) && !isPermanentTier(m.tier) && (Number(m.importance) || 0) < 0.85,
      )
      if (soft.length < 4) continue
      groups++
      try {
        const out = await generate({
          module: 'memory',
          usageTask: '合并相似记忆',
          cfg,
          system: `你是「${selfName(getConfig())}」。下面是同一个人名下的一些记忆条目，看有没有说的是同一件事、可以并成一条的。只并「确实是同一件事」的，拿不准就不要并；合并后的说法要保留原意，别添加没写过的东西。只输出 JSON：{"merges":[{"ids":[编号...],"text":"合并后的一句话"}]}，没有可并的就输出 {"merges":[]}。`,
          text: soft.map((m) => `#${m.id} ${m.text}`).join('\n'),
          maxTokens: 1200,
          temperature: 0.2,
        })
        calls++
        if (version !== shared.forgetVersion()) return { groups, calls, merged }
        const hit = String(out || '').match(/\{[\s\S]*\}/)
        let plan = { merges: [] }
        try {
          plan = hit ? JSON.parse(hit[0]) : { merges: [] }
        } catch (error) {
          log.debug?.(`合并 ${who}：模型输出不是合法 JSON，跳过`)
          continue
        }
        const arr = Array.isArray(plan.merges) ? plan.merges : []
        if (!arr.length) continue
        const s = load()
        for (const g of arr) {
          const ids = (g.ids || []).map(String)
          const text = String(g.text || '').trim()
          if (ids.length < 2 || !text) continue

          const allowed = new Set(soft.map((x) => String(x.id)))
          const members = s.items.filter(
            (m) => ids.includes(String(m.id)) && allowed.has(String(m.id)) && isCurrent(m),
          )
          if (members.length < 2) continue
          const keep = members.reduce((a, b) =>
            (Number(a.importance) || 0) >= (Number(b.importance) || 0) ? a : b,
          )
          keep.text = text
          keep.mergedAt = Date.now()
          keep.mergedFrom = (keep.mergedFrom || 0) + members.length
          for (const m of members) {
            if (m !== keep) {
              m.invalidAt = Date.now()
              m.validUntil = m.invalidAt
              merged++
            }
          }
        }
        save(s)
      } catch (error) {
        log.warn(`合并 ${who} 的记忆失败：`, error.message)
      }
    }
    if (groups) log.info(`记忆合并：看了 ${groups} 组、调了 ${calls} 次模型，并掉 ${merged} 条`)
    return { groups, calls, merged }
  }

  async function learnSelfStyle() {
    const version = shared.forgetVersion()
    const s = load()
    const pool = Object.entries(s.styles || {})
      .filter(([k]) => k !== 'self' && profileKey(k))
      .flatMap(([, v]) => v)
    if (pool.length < 3) return
    try {
      const out = await generate({
        module: 'memory',
        usageTask: '整理说话习惯',
        cfg: getConfig(),
        system: `你是「${selfName(getConfig())}」。下面是你和不同的人聊天时注意到的说话习惯，以及你自己已经养成的说法。挑出你和大家聊久了、自然会被带上的说话方式（口头禅、语气词、发消息的节奏），保持你原本的性格，不超过 6 条，每条不超过 20 字。只输出 JSON 数组。`,
        text: `已经养成的：\n${
          styleOf('self')
            .map((x) => '- ' + x)
            .join('\n') || '（还没有）'
        }\n\n大家的说话习惯：\n${pool.map((x) => '- ' + x).join('\n')}`,
        maxTokens: 800,
        temperature: 0.3,
      })
      if (version !== shared.forgetVersion()) return
      const m = out.match(/\[[\s\S]*\]/)
      const arr = m
        ? JSON.parse(m[0]).map((t) => String(typeof t === 'string' ? t : t?.text || ''))
        : []
      if (arr.length) setStyle('self', arr)
    } catch (error) {
      log.warn('沉淀说话方式失败：', error.message)
    }
  }

  async function extractIdle() {
    if (busy) return { ok: true, busy: true }
    busy = true
    const startedAt = Date.now()
    let batches = 0
    try {
      await hub?.refreshFriends?.()
      const pending = new Map()
      const latest = new Map()
      const state = load()
      for (const day of hub.chatLogDays()) {
        if (day > dayKey()) continue
        const all = hub.chatLogOf(day)
        const saved = state.processed?.[day]
        const progress =
          saved && typeof saved === 'object' ? saved : { offset: 0, end: 0, chats: {} }
        const seen: Record<string, any> = {}
        for (let i = 0; i < all.length; i++) {
          const l = all[i]
          const chatId = String(l.chatId || '')
          if (!isPrivateRoom(chatId) && !isSharedRoom(chatId)) continue
          if (!l.forgottenAt && Number(l.t) > (latest.get(chatId) || 0))
            latest.set(chatId, Number(l.t))
          if (i < (progress.offset || 0)) continue
          const position = seen[chatId] || 0
          if (i < (progress.end || 0)) seen[chatId] = position + 1
          if (i < (progress.end || 0) && position < (progress.chats?.[chatId] || 0)) continue
          if (l.forgottenAt || isIdleDone(progress, i)) continue
          if (!pending.has(chatId)) pending.set(chatId, new Map())
          const days = pending.get(chatId)
          if (!days.has(day)) days.set(day, [])
          days.get(day).push({ line: l, index: i })
        }
      }
      const idleMs = (getConfig().memory.extractIdleMinutes ?? 30) * 60_000
      const minLines = getConfig().memory.extractMinLines ?? 20

      const queues = [...pending.entries()]
        .map(([chatId, days]) => {
          const count = [...days.values()].reduce((n, rows) => n + rows.length, 0)
          const chunks = []
          for (const [day, rows] of days)
            for (let n = 0; n < rows.length; n += EXTRACT_LINES)
              chunks.push({ day, rows: rows.slice(n, n + EXTRACT_LINES) })
          return {
            chatId,
            count,
            lastAt: latest.get(chatId) || 0,
            chunks,
            cursor: 0,
            stopped: false,
          }
        })
        .filter((q) => q.count >= minLines && q.lastAt && startedAt - q.lastAt >= idleMs)
        .sort((a, b) =>
          compareExtractRank(
            extractRank(a.chatId, a.count, a.lastAt),
            extractRank(b.chatId, b.count, b.lastAt),
          ),
        )

      let lastActivityRevision = hub?.chatLogRevision?.()
      const lastActivity = (chatId) => {
        const revision = hub?.chatLogRevision?.()
        if (revision !== undefined && revision === lastActivityRevision)
          return latest.get(chatId) || 0

        latest.clear()
        for (const d of hub.chatLogDays())
          for (const l of hub.chatLogOf(d)) {
            const id = String(l.chatId || '')
            if (!(isPrivateRoom(id) || isSharedRoom(id)) || l.forgottenAt) continue
            const t = Number(l.t) || 0
            if (t > (latest.get(id) || 0)) latest.set(id, t)
          }
        lastActivityRevision = revision
        return latest.get(chatId) || 0
      }
      let progressed = true
      while (batches < EXTRACT_LIMIT && progressed) {
        progressed = false
        for (const q of queues) {
          if (batches >= EXTRACT_LIMIT) break
          while (!q.stopped && q.cursor < q.chunks.length) {
            const last = lastActivity(q.chatId)
            if (!last || Date.now() - last < idleMs) {
              q.stopped = true
              break
            }
            const task = q.chunks[q.cursor++]
            const current = hub.chatLogOf(task.day)
            const part = task.rows.flatMap(({ index }) => {
              const line = current[index]
              return line?.chatId === q.chatId && !line.forgottenAt ? [{ index, line }] : []
            })
            if (!part.length) {
              progressed = true
              continue
            }

            if (turnInProgress()) {
              noteTurnYield()
              return { ok: true, batches, yielded: true }
            }
            if (!(await reserveBatch())) return { ok: true, batches }
            const version = shared.forgetVersion()
            const key = `idle:${task.day}:${q.chatId}:${part[0].index}`
            const checkpoint = () => {
              if (
                extractionStale(
                  task.day,
                  part.filter((x) => !x.line.forgottenAt).map((x) => x.index),
                  version,
                )
              )
                throw new Error('聊天中有新的忘记请求，稍后重新提炼')
              const s = load()
              if (s.badBatches) delete s.badBatches[key]
              s.processed = s.processed || {}
              const saved = s.processed[task.day]
              const progress =
                saved && typeof saved === 'object' ? saved : { offset: 0, end: 0, chats: {} }
              s.processed[task.day] = {
                ...progress,
                idle: markIdle(
                  progress,
                  part.map((x) => x.index),
                ),
              }
              save(s)
            }
            const r = await extractLines(
              q.chatId,
              part.map((x) => x.line),
              checkpoint,
            )
            if (!r.ok) {
              const fails = await recordBatchFailure(key, r)
              log.warn(`${q.chatId} 的空闲批次连续 ${fails} 次提炼不出来，跳过（流水还在）`)
              await persist(checkpoint)
            }
            batches++
            progressed = true
            break
          }
        }
      }
      return { ok: true, batches }
    } catch (error) {
      log.warn('空闲提炼失败：', error.message)
      return { ok: false, message: error.message }
    } finally {
      try {
        if (batches) await refreshProfiles(startedAt)
      } finally {
        hintCache.tail = null
        busy = false
      }
    }
  }

  async function cleanupWithoutExtraction(days) {
    if (busy) return
    busy = true
    try {
      const cutoff = days < 0 ? '' : dayKey(new Date(Date.now() - days * 86400_000))
      for (const day of hub.chatLogDays() || []) {
        if (!cutoff || day >= cutoff) continue
        const rows = structuredClone(hub.chatLogOf(day))
        if (!(await compressChatlog(day, rows))) break
        if (digest(hub.chatLogOf(day)) !== digest(rows)) continue
        if (!(await deleteLogAndProgress(day))) break
      }
      await compressOld()
    } finally {
      busy = false
      hintCache.tail = null
    }
  }

  let tickBusy = false
  async function tick() {
    if (getConfig().debug) return
    if (tickBusy) return
    tickBusy = true
    try {
      return await tickOnce()
    } finally {
      tickBusy = false
    }
  }

  async function tickOnce() {
    const cfg = getConfig().memory
    const ready = !cfg.enabled || !deps.modelReady || await deps.modelReady()
    if (ready && cfg.enabled && cfg.shortTerm !== false && !busy) await updateShortTerms()
    if (cfg.enabled && cfg.vector?.enabled) {
      const indexed = () => index().docs.map((d) => d.it)
      try {
        await vector.sync(indexed(), indexed)

        await buildAssoc()
      } catch (error) {
        log.debug?.('向量索引同步失败，稍后再试')
      }
    }
    if (!ready && (cfg.dailyConsolidate || cfg.gistEnabled !== false)) return
    if (!cfg.enabled || !cfg.dailyConsolidate) {
      const keepDays = Number(getConfig().memory.keepChatlogDays)
      if (keepDays !== -1) {
        const days = keepDays > 0 ? keepDays : 14
        if (cfg.gistEnabled === false) {
          const cutoff = dayKey(new Date(Date.now() - days * 86400_000))
          for (const day of hub.chatLogDays() || [])
            if (day < cutoff) await deleteLogAndProgress(day)
        } else if (cfg.enabled) await cleanupWithoutExtraction(days)
      } else if (cfg.enabled && cfg.gistEnabled !== false) await cleanupWithoutExtraction(-1)
      return
    }
    const s = load()
    const today = dayKey()
    const now = new Date()
    const mins = now.getHours() * 60 + now.getMinutes()
    const runs = s.runs || {}
    const due = (cfg.consolidateTimes || []).filter((t) => {
      const [hh, mm] = String(t).split(':').map(Number)
      return mins >= hh * 60 + mm && runs[t] !== today
    })
    if (Date.now() < retryAt || busy) return
    const r: Record<string, any> = due.length
      ? await consolidate({ includeToday: true, background: true })
      : cfg.extractIdleMinutes > 0
        ? await extractIdle()
        : { ok: true }
    if (r.busy) return

    failures = r.ok ? 0 : failures + 1
    retryAt = r.ok ? 0 : Date.now() + Math.min(120, 10 * 2 ** (failures - 1)) * 60_000

    try {
      if (r.ok && due.length && (!r.incomplete || r.budgetExhausted)) {
        await persist(() => {
          const s2 = load()
          s2.runs = { ...(s2.runs || {}) }
          for (const t of due) s2.runs[t] = today
          save(s2)
        })
        if (r.budgetExhausted)
          log.info('今天的提炼预算用完了，剩下的流水留到明天或手动「现在整理一次」')
      }
      if (!(await flush())) throw Object.assign(Error('记忆写入冲突'), { code: 'MEMORY_CONFLICT' })
    } catch (error) {
      if (!isMemoryConflict(error)) throw error
      // 写入一直撞上别的操作：不要下一分钟立刻再来一轮，按失败退避。
      failures++
      retryAt = Date.now() + Math.min(120, 10 * 2 ** (failures - 1)) * 60_000
      log.warn('后台整理的结果和别的记忆操作冲突，先暂停一会儿再试')
    }
  }

  return {
    dayKey,
    isIdleDone,
    safeGistText,
    compressDetails,
    turnInProgress,
    noteTurnYield,
    consolidate,
    tick,
    isBusy: () => busy,
  }
}
