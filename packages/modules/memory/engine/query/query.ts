import { isSecretMemory } from '../../../../../src/core/store/memory-visibility.ts'
import { isSharedRoom, sameRoomAccount } from '../../../../../src/core/bot/room.ts'
import {
  followUpHint, parseMemoryCommand, tokenize, matchesMemoryKeyword,
} from '../../../../../src/chat/memory-text.ts'
import {
  ASSOC_RECALL_LIMIT, ASSOC_HOPS, ASSOC_HOPS_MAX, ASSOC_HOP_DECAY, validFromOf, validUntilOf, isCurrent,
  pastWindow, isPersonalMemory, saidTime, retention,
} from './facts.ts'

export {
  parseReflection,
  parseFacts,
  parseExtraction,
  normalizeRelation,
  relationText,
  relationPair,
  relationHas,
  COMPRESS,
  compressionClusters,
  parseAbstract,
  checkAbstractText,
} from './parse.ts'
export { followUpHint, parseMemoryCommand, tokenize, matchesMemoryKeyword }

export type MemoryVisibleOptions = Partial<
  Record<
    | 'sharedSource'
    | 'gistChatId'
    | 'includeGroup'
    | 'groupChatId'
    | 'accountRoom'
    | 'ownerScope'
    | 'scopeChatId'
    | 'excludeAbout'
    | 'onlyAbout'
    | 'requireAbout'
    | 'now'
    | 'about'
    | 'minRelevance'
    | 'vectorHits'
    | 'period'
    | 'includeInvalid'
    | 'allowAboutOnly'
    | 'preferPersonal'
    | 'retentionBase'
    | 'minScore'
    | 'rrf'
    | 'limit'
    | 'related'
    | 'assocLimit'
    | 'assocMap'
    | 'assocHops'
    | 'assocHopDecay'
    | 'assoc'
    | 'includeToday'
    | 'background',
    any
  >
>
export type SearchOptions = MemoryVisibleOptions
export type NormalizeRelationOptions = Partial<Record<'chatId' | 'names' | 'owner' | 'owners', any>>
export type CompressionClustersOptions = Partial<Record<'now' | 'afterDays' | 'minItems', any>>

export const NATIVE_MEMORY_VIEW = Symbol('nativeMemoryView')

export function buildIndex(items) {
  const df = new Map()
  const docs = items.map((it) => {
    const toks = tokenize(
      `${it.text} ${it.kind === 'seen' ? `${it.meta?.title || ''} ${it.meta?.author || ''}` : ''} ${(it.tags || []).join(' ')} ${it.aboutName || ''}`,
    )
    const tf = new Map()
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1)
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1)
    return { it, tf, len: toks.length || 1 }
  })
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1)
  return { docs, df, avgLen, N: docs.length }
}

export function memoryVisible(item, o: MemoryVisibleOptions = {}) {
  if (isSecretMemory(item)) return false
  if (o.accountRoom && item.chatId && !sameRoomAccount(o.accountRoom, item.chatId)) return false
  const has = (values, id) =>
    (Array.isArray(values) ? values : values ? [values] : []).map(String).includes(String(id))
  if (item.kind === 'gist' && (!o.gistChatId || item.chatId !== o.gistChatId)) return false
  if (o.sharedSource && item.chatId && item.chatId !== o.accountRoom && !o.sharedSource(item))
    return false
  const group = item.scope === 'group'
  if (group && (!isSharedRoom(String(item.chatId || '')) || item.about)) return false
  if (group && !o.includeGroup && (!o.groupChatId || item.chatId !== o.groupChatId)) return false
  if (!group && o.ownerScope === false && String(item.chatId || '') !== String(o.scopeChatId || ''))
    return false
  if (!group && item.about && has(o.excludeAbout, item.about)) return false
  if (!group && o.onlyAbout && item.about && !has(o.onlyAbout, item.about)) return false
  if (!group && o.requireAbout && !item.about) return false
  return true
}

export function search(idx, query, o: SearchOptions = {}) {
  const q = [...new Set(tokenize(query))]
  const now = o.now ?? Date.now()
  const aboutSet = new Set(
    (Array.isArray(o.about) ? o.about : o.about ? [o.about] : []).map(String),
  )
  const minRelevance = Math.max(0, Math.min(1, Number(o.minRelevance) || 0))
  const vectors = new Map()
  if (Array.isArray(o.vectorHits))
    for (const hit of o.vectorHits) {
      if (
        hit &&
        Number.isFinite(hit.similarity) &&
        hit.similarity >= Math.max(0.55, minRelevance) &&
        (!vectors.has(hit.id) || vectors.get(hit.id) < hit.similarity)
      )
        vectors.set(hit.id, hit.similarity)
    }
  const k1 = 1.4
  const b = 0.7
  const scored = []
  const eligible = new Map()
  const period = o.period === undefined ? pastWindow(query, now) : o.period
  for (const d of idx.docs) {
    if (!memoryVisible(d.it, o)) continue
    let s = 0
    const why = []
    for (const t of q) {
      const f = d.tf.get(t)
      if (!f) continue
      const n = idx.df.get(t) || 0
      const idf = Math.log(1 + (idx.N - n + 0.5) / (n + 0.5))
      const part = (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.len) / idx.avgLen))
      s += part
      why.push([t, part])
    }
    const it = d.it
    if (!o.includeInvalid) {
      if (period) {
        const from = validFromOf(it) || 0
        const until = validUntilOf(it) ?? Infinity
        if (from >= period.end || until <= period.start || until <= from) continue
      } else if (!isCurrent(it, now)) continue
    }
    eligible.set(it.id, it)
    const aboutHit = Boolean(it.about) && aboutSet.has(String(it.about))
    const vector = vectors.get(it.id)
    const aboutOnly = s <= 0 && vector === undefined && aboutHit

    if (s <= 0 && vector === undefined && !(o.allowAboutOnly && aboutOnly)) continue

    const relevance = Math.max(s / (1 + s), why.length / (q.length || 1), vector ?? 0)
    if (relevance < minRelevance) continue
    const importance = 0.6 + 0.8 * Number(it.importance ?? 0.5)
    let score =
      ((s > 0 ? s : (vector ?? 0)) + (aboutHit ? 0.8 : 0)) *
      importance *
      (0.55 + 0.45 * retention(it, now, o.retentionBase))
    if (o.preferPersonal && isPersonalMemory(it)) score *= 1.4
    scored.push({
      it,
      score,
      relevance,
      keyword: s,
      vector,
      aboutOnly,
      why: why
        .sort((x, y) => y[1] - x[1])
        .slice(0, 3)
        .map((w) => w[0])
        .concat(aboutHit ? ['（关于这个人）'] : [], vector !== undefined ? ['（语义相关）'] : []),
    })
  }

  const hits = scored.filter(
    (x) => (x.keyword > 0 || (o.allowAboutOnly && x.aboutOnly)) && x.score >= (o.minScore ?? 0.35),
  )
  if (o.rrf !== false) {
    const ranks = (value) => {
      const sorted = [...hits].sort((a, b) => value(b) - value(a))
      let rank = 0
      return new Map(
        sorted.map((h, i) => {
          if (!i || value(h) !== value(sorted[i - 1])) rank = i + 1
          return [h, rank]
        }),
      )
    }
    const keywordRank = ranks((h) => h.keyword)
    const timeRank = ranks((h) => saidTime(h.it) || 0)
    const fused = (h) => 1 / (60 + keywordRank.get(h)) + 1 / (60 + timeRank.get(h))
    hits.sort(
      (a, b) =>
        Math.floor(b.score * 10) - Math.floor(a.score * 10) ||
        fused(b) - fused(a) ||
        b.score - a.score,
    )
  } else hits.sort((a, b) => b.score - a.score)
  if (vectors.size) {
    const keywordRank = new Map(hits.map((h, i) => [h, i + 1]))
    const have = new Set(hits)
    for (const hit of scored) if (hit.vector !== undefined && !have.has(hit)) hits.push(hit)
    const vectorRank = new Map(
      hits
        .filter((h) => h.vector !== undefined)
        .sort((a, b) => b.vector - a.vector)
        .map((h, i) => [h, i + 1]),
    )
    const fused = (h) =>
      (keywordRank.has(h) ? 1 / (60 + keywordRank.get(h)) : 0) +
      (vectorRank.has(h) ? 1 / (60 + vectorRank.get(h)) : 0)
    hits.sort((a, b) => fused(b) - fused(a) || b.score - a.score)
  }
  const limit = Math.max(0, o.limit ?? 6)
  const selected = hits.slice(0, limit)
  if (o.related !== false) {
    const have = new Set(selected.map((h) => h.it.id))
    for (const hit of [...selected])
      for (const id of hit.it.related || []) {
        if (selected.length >= limit) break
        const it = eligible.get(id)
        if (!it || have.has(id)) continue
        const relevance = hit.relevance * 0.6
        if (relevance < minRelevance) continue
        selected.push({ it, score: hit.score * 0.6, relevance, why: ['（相关的事）'] })
        have.add(id)
      }
  }

  const assocMax = Math.min(
    ASSOC_RECALL_LIMIT,
    Math.max(0, Number(o.assocLimit ?? ASSOC_RECALL_LIMIT)),
  )
  const assocMap = o.assocMap && typeof o.assocMap === 'object' ? o.assocMap : null
  const hopsMax = Math.max(
    0,
    Math.min(
      ASSOC_HOPS_MAX,
      Number.isFinite(Number(o.assocHops)) ? Number(o.assocHops) : ASSOC_HOPS,
    ),
  )
  const hopDecay = Math.max(
    0.1,
    Math.min(
      1,
      Number.isFinite(Number(o.assocHopDecay)) ? Number(o.assocHopDecay) : ASSOC_HOP_DECAY,
    ),
  )
  if (o.assoc !== false && assocMax > 0 && hopsMax > 0 && assocMap) {
    const visited = new Set(selected.map((h) => h.it.id))
    let taken = 0

    let frontier = [...selected]
      .sort((a, b) => b.score - a.score)
      .map((h) => ({ it: h.it, score: h.score, hop: 0 }))
    for (let hop = 1; hop <= hopsMax && taken < assocMax && frontier.length; hop += 1) {
      const remainingHops = hopsMax - hop + 1
      const remaining = assocMax - taken
      const quota =
        hop === hopsMax
          ? remaining
          : Math.max(1, Math.min(remaining - (remainingHops - 1), Math.ceil(remaining / 2)))
      let thisHop = 0
      const next = []

      if (hop === 1) {
        for (const src of frontier) {
          if (thisHop >= quota || taken >= assocMax) break
          const edges = Array.isArray(assocMap[String(src.it.id)])
            ? assocMap[String(src.it.id)]
            : []
          for (const edge of edges) {
            if (thisHop >= quota || taken >= assocMax) break
            const id = Array.isArray(edge) ? String(edge[0]) : String(edge?.id || '')
            const w = Math.max(0, Math.min(1, Number(Array.isArray(edge) ? edge[1] : edge?.w) || 0))
            if (!id || visited.has(id)) continue
            const it = eligible.get(id)
            if (!it || it.kind === 'gist') continue
            const score = src.score * w * (0.6 + 0.4 * retention(it, now, o.retentionBase))
            visited.add(id)
            taken++
            thisHop++
            selected.push({
              it,
              score,
              why: ['（联想）'],
              assocOf: src.it.id,
              assocW: w,
              assocHop: 1,
            })
            next.push({ it, score, hop })
            break
          }
        }

        for (const src of frontier) {
          if (thisHop >= quota || taken >= assocMax) break
          const edges = Array.isArray(assocMap[String(src.it.id)])
            ? assocMap[String(src.it.id)]
            : []
          for (const edge of edges) {
            if (thisHop >= quota || taken >= assocMax) break
            const id = Array.isArray(edge) ? String(edge[0]) : String(edge?.id || '')
            const w = Math.max(0, Math.min(1, Number(Array.isArray(edge) ? edge[1] : edge?.w) || 0))
            if (!id || visited.has(id)) continue
            const it = eligible.get(id)
            if (!it || it.kind === 'gist') continue
            const score = src.score * w * (0.6 + 0.4 * retention(it, now, o.retentionBase))
            visited.add(id)
            taken++
            thisHop++
            selected.push({
              it,
              score,
              why: ['（联想）'],
              assocOf: src.it.id,
              assocW: w,
              assocHop: 1,
            })
            next.push({ it, score, hop })
          }
        }
      } else {
        for (const src of frontier) {
          if (thisHop >= quota || taken >= assocMax) break
          const edges = Array.isArray(assocMap[String(src.it.id)])
            ? assocMap[String(src.it.id)]
            : []
          for (const edge of edges) {
            if (thisHop >= quota || taken >= assocMax) break
            const id = Array.isArray(edge) ? String(edge[0]) : String(edge?.id || '')
            const w = Math.max(0, Math.min(1, Number(Array.isArray(edge) ? edge[1] : edge?.w) || 0))
            if (!id || visited.has(id)) continue
            const it = eligible.get(id)
            if (!it || it.kind === 'gist') continue

            const score =
              src.score *
              w *
              (0.6 + 0.4 * retention(it, now, o.retentionBase)) *
              (hop === 1 ? 1 : hopDecay * (hop - 1))
            visited.add(id)
            taken++
            thisHop++
            const hit = {
              it,
              score,
              why: [`（联想${hop > 1 ? '·' + hop + ' 跳' : ''}）`],
              assocOf: src.it.id,
              assocW: w,
              assocHop: hop,
            }
            selected.push(hit)
            next.push({ it, score, hop })
            if (selected.length >= limit + assocMax) break
          }
        }
      }
      frontier = next
      if (selected.length >= limit + assocMax) break
    }
  }

  return selected.map(({ keyword, vector, aboutOnly, ...hit }) => hit)
}

export {
  isSelfFact, ExtractionFormatError, NO_ARRAY, EXTRACT_RETRY_TOKENS, VIA_NAMES, RELATED_MIN_SCORE,
  RELATED_LIMIT, ASSOC_MIN_SIM, ASSOC_LIMIT, ASSOC_RECALL_LIMIT, ASSOC_HOPS, ASSOC_HOPS_MAX,
  ASSOC_HOP_DECAY, ASSOC_BUMP, ASSOC_BUMP_EVERY, TIER_GROW, SEEN_META_LIMITS, validFromOf, validUntilOf,
  isCurrent, FOLLOW_UP_DELAYS, followUpChatAllowed, followUpPerson, parseFollowUpAt, parseValidityDate,
  validityText, eventText, seenMeta, pastWindow, isPersonalMemory, AGREEMENT_QUERY, isAgreementMemory,
  EVENT_QUERY, agoText, whenText, saidTime, parseSaidAt, stamp, memoryLine, shouldForget, RETENTION_BASE,
  retention, looksLikeRuleMemory, stripMemoryHints,
} from './facts.ts'
export {
  cleanRelated, assocSignature, cleanAssocMap, similarity, conflicting, sameFact,
} from './links.ts'
