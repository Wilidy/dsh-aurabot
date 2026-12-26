import { isSecretMemory } from '../../../../src/core/store/memory-visibility.ts'
import { canReadGroup, receivesGroupMemory } from '../../../../src/chat/memory-sharing.ts'
import { isOwnerRoom, ownersForRoom } from '../../../../src/core/config/owners.ts'
import { isPrivateRoom, isSharedRoom, roomOf } from '../../../../src/core/bot/room.ts'
import { join } from 'node:path'
import { readJson, writeJson } from '../../../../src/core/store/index.ts'
import type { RecallAsyncOptions, RecallOptions, VectorHitsOptions } from './types.ts'
import {
  ASSOC_MIN_SIM,
  ASSOC_LIMIT,
  ASSOC_RECALL_LIMIT,
  ASSOC_HOPS,
  ASSOC_HOP_DECAY,
  ASSOC_BUMP,
  ASSOC_BUMP_EVERY,
  TIER_GROW,
  isCurrent,
  pastWindow,
  assocSignature,
  cleanAssocMap,
  tokenize,
  search,
  isPersonalMemory,
  AGREEMENT_QUERY,
  isAgreementMemory,
  EVENT_QUERY,
  retention,
  parseMemoryCommand,
  compressionClusters,
} from './query/query.ts'

export function createRecall(deps: Record<string, any>) {
  const {
    vector,
    reranker,
    storage,
    load,
    save,
    currentForgetVersion,
    index,
    add,
    getConfig,
    log,
    directory,
  } = deps
  const recallFile = () => join(directory, 'recall-log.json')
  const RECALL_KEEP = 200
  const recallLog = readJson(recallFile(), () => [])
  const saveRecalls = () => {
    try {
      writeJson(recallFile(), recallLog)
    } catch (error) {
      log.debug?.('记不下召回日志：', error.message)
    }
  }

  function growTier(m, cfg) {
    const g = { ...TIER_GROW, ...((cfg ?? getConfig().memory?.tierGrow) || {}) }
    if (g.enabled === false) return
    const now = Date.now()
    const perDay = Math.max(0, Number(g.perDay) || 0)

    const rawCap = Number(g.cap)
    const cap = Number.isFinite(rawCap) ? Math.max(0, Math.min(1, rawCap)) : 0.85

    const earnable = (Number(m.hitDays) || 0) >= (Number(g.minHitDays) || 0)
    if (earnable && perDay > 0) {
      const since = Number(m.tierSince) || 0
      if (!since) {
        m.tierSince = now
      } else {
        const days = Math.floor(Math.max(0, (now - since) / 86400_000))
        if (days > 0) {
          const current = Number(m.importance ?? 0.5)
          if (current < cap) m.importance = Math.min(cap, current + perDay * days)
          m.tierSince = since + days * 86400_000
        }
      }
    }

    if (m.tier === 'core') return
    const cur = Number.isInteger(m.tier) ? m.tier : -1

    if (cur === 0) return
    const hitDays = Number(m.hitDays) || 0
    const imp = Number(m.importance) || 0
    const t2 = { ...TIER_GROW.tier2, ...(g.tier2 || {}) }
    const t3 = { ...TIER_GROW.tier3, ...(g.tier3 || {}) }
    if (cur < 3 && hitDays >= (Number(t3.hitDays) || 10) && imp >= (Number(t3.imp) || 0.75))
      m.tier = 3
    else if (cur < 2 && hitDays >= (Number(t2.hitDays) || 5) && imp >= (Number(t2.imp) || 0.6))
      m.tier = 2
  }

  function touch(hits, incoming?: string) {
    if (incoming !== undefined) {
      const terms = new Set(tokenize(incoming))
      hits = hits.filter(
        (h) =>
          !h.assocOf &&
          !h.aboutOnly &&
          !h.why?.includes('（上一句）') &&
          h.why?.some((term) => terms.has(term) && term.length >= 2),
      )
    }
    if (!hits.length) return
    const s = load()
    const items = new Map<string, any>((s.items || []).map((x) => [x.id, x]))
    const gists = new Map<string, any>((s.gists || []).map((x) => [x.id, x]))
    const grow = getConfig().memory?.tierGrow || {}

    const assocPerDay = Math.max(1, Math.round(Number(grow.assocPerHitDay) || 2))

    const hitDaysCap = 40
    const today = new Date().toDateString()

    const countDay = (m) => {
      if (m.lastHitDay === today) return false
      m.lastHitDay = today
      m.hitDays = Math.min(hitDaysCap, (m.hitDays || 0) + 1)
      return true
    }
    for (const h of hits) {
      const m = (h.it.kind === 'gist' ? gists : items).get(h.it.id)
      if (!m) continue
      m.hits = (m.hits || 0) + 1
      m.lastHit = Date.now()
      if (h.assocOf) {
        const seen = Number(m.assocSeen) || 0
        m.assocSeen = Math.min(assocPerDay, seen + 1)
        if (m.assocSeen >= assocPerDay && countDay(m)) {
          m.assocSeen = 0
          growTier(m, grow)
        }
        continue
      }

      countDay(m)
      if (h.it.kind === 'gist') continue
      growTier(m, grow)
    }

    const bumped = new Set()
    const map = s.assoc && typeof s.assoc === 'object' ? s.assoc : {}
    for (const h of hits) {
      const from = String(h.assocOf || '')
      const to = String(h.it.id || '')
      if (!from || !to) continue
      if (bumped.size >= ASSOC_RECALL_LIMIT) break
      const key = from < to ? `${from}|${to}` : `${to}|${from}`
      if (bumped.has(key)) continue
      bumped.add(key)

      for (const [a, b] of [
        [from, to],
        [to, from],
      ]) {
        const list = Array.isArray(map[a]) ? map[a] : null
        if (!list) continue
        const edge = list.find((e) => (Array.isArray(e) ? String(e[0]) : String(e?.id || '')) === b)
        if (!Array.isArray(edge)) continue

        edge[2] = (Number(edge[2]) || 0) + 1
        if (edge[2] % ASSOC_BUMP_EVERY === 0)
          edge[1] = Math.min(1, Math.round(((Number(edge[1]) || 0) + ASSOC_BUMP) * 1000) / 1000)
      }
    }

    s.assoc = cleanAssocMap(s.assoc, s.items)
    storage.save(s)
  }
  function recall(
    query,
    {
      about,
      limit,
      where = '',
      context = '',
      onlyAbout,
      preferPersonal,
      requireAbout,
      shown = true,
      groupChatId = '',
      includeGroup = false,
      excludeAbout = '',
      vectorHits,
      period,
    }: RecallOptions = {},
  ) {
    const max = limit ?? getConfig().memory.recallCount
    const prefer =
      (preferPersonal ?? getConfig().memory?.preferPersonal !== false) &&
      !EVENT_QUERY.test(String(query || ''))
    const agreementQuery = AGREEMENT_QUERY.test(String(query || ''))

    const memCfgNum = getConfig().memory
    const assocQuota =
      memCfgNum.assoc?.enabled !== false && memCfgNum.vector?.enabled !== false
        ? Math.max(0, Number(memCfgNum.assoc?.recall) || 3)
        : 0
    const take = prefer ? (agreementQuery ? 500 : Math.max(max, 1) * 4) : max + assocQuota
    const pick = (list) => {
      const order = (arr) => {
        if (agreementQuery) {
          const agreements = arr.filter((h) => isAgreementMemory(h.it))
          const personal = arr.filter((h) => isPersonalMemory(h.it) && !isAgreementMemory(h.it))
          const other = arr.filter((h) => !isPersonalMemory(h.it))
          return [...agreements, ...personal, ...other]
        }
        const personal = arr.filter((h) => isPersonalMemory(h.it))
        const other = arr.filter((h) => !isPersonalMemory(h.it))
        return [...personal, ...other]
      }
      const direct = list.filter((h) => !h.assocHop)
      const assoc = list.filter((h) => h.assocHop)
      const head = (prefer ? order(direct) : direct).slice(0, max)

      const tail = head.length ? assoc.slice(0, assocQuota) : []
      return [...head, ...tail]
    }
    const id = String(where).split('（')[0]
    const room = roomOf(id)
    if (!room && /^(private|group|channel):/.test(id)) return []
    const ownerPrivate = isOwnerRoom(getConfig(), id)
    const excluded = [
      ...(Array.isArray(excludeAbout) ? excludeAbout : excludeAbout ? [excludeAbout] : []),
      ...(!ownerPrivate ? ownersForRoom(getConfig(), id) : []),
    ]

    const socialScope = Boolean(room) && !ownerPrivate
    const cfg = getConfig()
    const receivesShared = room && receivesGroupMemory(cfg, id)
    const sharedSource = (item) => {
      const source = roomOf(item.chatId)
      return (
        receivesShared &&
        source &&
        item.scope === 'group' &&
        room &&
        source.platform === room.platform &&
        source.botId === room.botId &&
        item.selfId &&
        item.selfId === deps.accountSelfId?.(source.botId, source.platform) &&
        canReadGroup(cfg, id, item.chatId, item.selfId, item.personaId)
      )
    }

    const memoryCfg = getConfig().memory
    const assocOn =
      memoryCfg.assoc?.enabled !== false &&
      memoryCfg.vector?.enabled !== false &&
      memoryCfg.enabled !== false

    const options = {
      retentionBase: memoryCfg.retentionBase,
      minRelevance: getConfig().memory.recallMinRelevance ?? 0,
      allowAboutOnly: agreementQuery,
      preferPersonal: prefer,
      period: period ?? pastWindow(query, Date.now(), memoryCfg.recallTriggers),
      about,
      onlyAbout,
      requireAbout,
      gistChatId:
        (isPrivateRoom(id) || isSharedRoom(id)) &&
        (!isSharedRoom(id) || getConfig().memory.groupMemory !== false)
          ? id
          : '',
      accountRoom: room ? id : '',
      sharedSource: room ? sharedSource : undefined,
      ownerScope: !socialScope,
      scopeChatId: socialScope ? id : '',
      groupChatId:
        getConfig().memory.groupMemory !== false && id === groupChatId && isSharedRoom(id)
          ? id
          : '',
      includeGroup: getConfig().memory.groupMemory !== false && receivesShared,
      excludeAbout: excluded,
      rrf: getConfig().memory.searchRrf !== false,
      assoc: assocOn,
      assocLimit: memoryCfg.assoc?.recall ?? ASSOC_RECALL_LIMIT,
      assocHops: memoryCfg.assoc?.hops ?? ASSOC_HOPS,
      assocHopDecay: memoryCfg.assoc?.hopDecay ?? ASSOC_HOP_DECAY,
      assocMap: assocOn ? load().assoc || null : null,
    }
    const idx = index()

    const valid =
      Array.isArray(vectorHits) &&
      vectorHits.length &&
      vector &&
      typeof vector.validIds === 'function'
        ? new Set(vector.validIds(idx.docs.map((d) => d.it)))
        : null
    const currentHits = valid ? vectorHits.filter((h) => valid.has(h.id)) : []
    let hits = pick(search(idx, query, { ...options, limit: take, vectorHits: currentHits }))

    if (context && hits.length < max) {
      const have = new Set(hits.map((h) => h.it.id))
      for (const h of pick(search(index(), context, { ...options, limit: take, minScore: 0.5 }))) {
        if (hits.length >= max) break
        if (!have.has(h.it.id) && h.relevance * 0.6 >= options.minRelevance) {
          hits.push({
            ...h,
            score: h.score * 0.6,
            relevance: h.relevance * 0.6,
            why: [...(h.why || []), '（上一句）'],
          })
          have.add(h.it.id)
        }
      }
    }
    recallLog.unshift({
      at: Date.now(),
      where,
      query: String(query).slice(0, 120),
      hits: hits.map((h) => ({
        id: h.it.id,
        text: h.it.text,
        score: Number(h.score.toFixed(2)),
        why: h.why || [],
      })),
    })
    recallLog.length = Math.min(recallLog.length, RECALL_KEEP)
    saveRecalls()
    if (shown) touch(hits)
    return hits
  }

  async function recallAsync(query, opts: RecallAsyncOptions = {}) {
    const version = currentForgetVersion()
    const cfg = getConfig().memory
    const limit = Math.max(1, Number(opts.limit) || cfg.recallCount || 6)
    const candidateLimit = cfg.rerank?.enabled
      ? Math.max(limit, Math.min(50, Number(cfg.rerank.topN) || 20))
      : limit
    let hits = recall(query, { ...opts, limit: candidateLimit, shown: false })
    if (cfg.rerank?.enabled) {
      try {
        hits = await reranker.rank(query, hits)
      } catch (error) {
        log.debug('重排失败，保留原顺序：', error.message)
      }
    }
    if (version !== currentForgetVersion()) return []
    const current = new Set(index().docs.map((d) => d.it.id))
    hits = hits.filter((h) => current.has(h.it.id)).slice(0, limit)
    touch(hits)
    return hits
  }

  async function vectorHits(query, { respectForget = false }: VectorHitsOptions = {}) {
    const q = String(query || '').trim()
    if (
      !getConfig().memory.enabled ||
      !getConfig().memory.vector?.enabled ||
      !q ||
      (respectForget && parseMemoryCommand(q)?.action === 'forget')
    )
      return []
    try {
      const ids = vector.validIds(index().docs.map((d) => d.it))
      const total = Array.isArray(ids) ? ids.length : (ids && ids.size) || 0
      if (!total) return []
      const vec = await vector.queryVector(q)
      if (!vec) return []

      return vector.search(vec, ids, ids.length)
    } catch (error) {
      log.debug?.('向量查询失败，暂时使用关键词检索')
      return []
    }
  }

  const ASSOC_MAX_POOL = 900
  let assocRunning = false

  async function buildAssoc() {
    if (assocRunning) return { ok: false, message: '正在建边' }
    const cfg = getConfig().memory
    if (!cfg.enabled || !cfg.vector?.enabled) return { ok: false, message: '向量检索没开' }
    if (cfg.assoc?.enabled === false) return { ok: false, message: '联想关着' }
    if (!vector || typeof vector.all !== 'function')
      return { ok: false, message: '当前向量实现不支持联想' }
    const minSim = Number(cfg.assoc?.minSim) || ASSOC_MIN_SIM
    const perNode = Math.max(1, Math.min(8, Number(cfg.assoc?.limit) || ASSOC_LIMIT))
    const s = load()
    const live = s.items.filter(
      (m) => !isSecretMemory(m) && isCurrent(m) && m.kind !== 'seen' && String(m.text || '').trim(),
    )
    let vectors
    try {
      vectors = vector.all()
    } catch (error) {
      return { ok: false, message: error.message }
    }
    if (!vectors || !vectors.size) return { ok: false, message: '还没有向量' }
    const sig = assocSignature(live, vectors.keys())
    if ((s.assocSig || '') === sig && s.assoc && Object.keys(s.assoc).length)
      return { ok: true, skipped: true }
    assocRunning = true
    try {
      const pool = live
        .filter((m) => vectors.has(String(m.id)))
        .sort(
          (a, b) =>
            (Number(b.importance) || 0) - (Number(a.importance) || 0) ||
            (Number(b.at) || 0) - (Number(a.at) || 0),
        )
        .slice(0, ASSOC_MAX_POOL)
      const buckets = new Map()
      for (const m of pool) {
        const key = JSON.stringify([
          m.chatId || '',
          m.about || '',
          m.scope || '',
          m.status || 'fact',
        ])
        if (!buckets.has(key)) buckets.set(key, [])
        buckets.get(key).push(m)
      }
      const edges = new Map()
      const put = (a, b, w) => {
        if (!edges.has(a)) edges.set(a, new Map())
        if (!edges.has(b)) edges.set(b, new Map())
        edges.get(a).set(b, Math.max(edges.get(a).get(b) || 0, w))
        edges.get(b).set(a, Math.max(edges.get(b).get(a) || 0, w))
      }
      for (const bucket of buckets.values()) {
        if (bucket.length < 2) continue
        for (let i = 0; i < bucket.length; i += 1) {
          const va = vectors.get(String(bucket[i].id))
          if (!va) continue
          for (let j = i + 1; j < bucket.length; j += 1) {
            const vb = vectors.get(String(bucket[j].id))
            if (!vb || va.length !== vb.length) continue
            let dot = 0
            for (let d = 0; d < va.length; d += 1) dot += va[d] * vb[d]
            if (dot < minSim) continue
            put(String(bucket[i].id), String(bucket[j].id), Math.round(dot * 1000) / 1000)
          }
        }

        await new Promise((r) => setImmediate(r))
      }

      const next = load()
      const old = next.assoc && typeof next.assoc === 'object' ? next.assoc : {}
      const built: Record<string, any> = {}
      for (const [id, near] of edges) {
        const walks = new Map(
          (Array.isArray(old[id]) ? old[id] : []).map((e) => [
            Array.isArray(e) ? String(e[0]) : String(e?.id || ''),
            Math.max(0, Math.round(Number(Array.isArray(e) ? e[2] : e?.count) || 0)),
          ]),
        )
        built[id] = [...near.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, perNode)
          .map(([other, w]) => [other, w, walks.get(other) || 0])
      }
      const cleaned = cleanAssocMap(built, next.items, perNode)
      const changed = JSON.stringify(old) !== JSON.stringify(cleaned)
      next.assoc = cleaned
      next.assocSig = sig
      next.assocBuiltAt = Date.now()
      if (changed) next.rev = (next.rev || 0) + 1
      save(next)
      const pairs = Object.values(cleaned).reduce((n, list) => n + list.length, 0) / 2
      if (changed)
        log.debug?.(
          `[记忆联想] 建好 ${cleaned ? Object.keys(cleaned).length : 0} 个节点、${Math.round(pairs)} 条关联边`,
        )
      return { ok: true, changed, nodes: Object.keys(cleaned).length, pairs: Math.round(pairs) }
    } catch (error) {
      log.debug?.('记忆联想建边失败：' + error.message)
      return { ok: false, message: error.message }
    } finally {
      assocRunning = false
    }
  }
  return { recallLog, saveRecalls, touch, recall, recallAsync, vectorHits, buildAssoc }
}
