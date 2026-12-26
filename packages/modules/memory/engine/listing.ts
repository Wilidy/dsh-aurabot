import { isSecretMemory } from '../../../../src/core/store/memory-visibility.ts'
import { ownerId } from '../../../../src/core/config/owners.ts'
import { userOf } from '../../../../src/core/bot/room.ts'
import { FACT_TIERS, tierDays, factTiers } from './query/rules.ts'
import type { MemoryState } from '../../../../src/types/memory.ts'
import type { PageOptions } from './types.ts'
import {
  retention, RELATED_LIMIT, ASSOC_LIMIT, validFromOf, validUntilOf, isCurrent, validityText, eventText,
  search,
} from './query/query.ts'

export function createMemoryListing({
  getConfig, index, load, vector, storage,
}: Record<string, any> & { load: () => MemoryState }) {
  function topicScore(text) {
    const owner = String(ownerId(getConfig()) || '')
    const hits = search(index(), text, {
      limit: 1,
      minScore: 0.01,
      excludeAbout: owner,
      rrf: getConfig().memory.searchRrf !== false,
    })
    return hits.length ? Math.min(1, hits[0].score / 3) : 0
  }

  function prepare(q, vectorHits) {
    const items = load().items

    const byId = new Map(items.map((m) => [m.id, m]))
    const assoc = load().assoc && typeof load().assoc === 'object' ? load().assoc : {}
    const now = Date.now()
    const base = getConfig().memory.retentionBase
    const withBy = (m) => ({
      ...m,
      strength: retention(m, now, base),
      validFrom: validFromOf(m),
      ...(validUntilOf(m) ? { validUntil: validUntilOf(m) } : {}),
      validityText: validityText(m),
      displayText: eventText(m),
      tierLabel:
        m.tier === 'core' ? '长期印象' : FACT_TIERS.find((t) => t.id === m.tier)?.label || '',
      tierDays: tierDays(m.tier, getConfig().memory.tierDays),
      ...(m.supersededBy ? { supersededText: byId.get(m.supersededBy)?.text || '' } : {}),
      relatedItems: (m.related || [])
        .map((id) => byId.get(id))
        .filter((other) => other && isCurrent(other))
        .slice(0, RELATED_LIMIT)
        .map((other) => ({ id: other.id, text: other.text, validityText: validityText(other) })),
      assocItems: (Array.isArray(assoc[String(m.id)]) ? assoc[String(m.id)] : [])
        .map((e) => ({
          id: Array.isArray(e) ? String(e[0]) : String(e?.id || ''),
          w: Array.isArray(e) ? Number(e[1]) || 0 : Number(e?.w) || 0,
        }))
        .map((e) => ({ ...e, other: byId.get(e.id) }))
        .filter((e) => e.other && isCurrent(e.other))
        .slice(0, ASSOC_LIMIT)
        .map((e) => ({
          id: e.id,
          w: e.w,
          text: e.other.text,
          validityText: validityText(e.other),
        })),
    })

    let raw
    if (!q) {
      raw = items
        .slice()
        .sort((a, b) => Number(!isCurrent(a)) - Number(!isCurrent(b)) || b.at - a.at)
    } else {
      const idx = index()
      const valid =
        Array.isArray(vectorHits) &&
        vectorHits.length &&
        vector &&
        typeof vector.validIds === 'function'
          ? new Set(vector.validIds(idx.docs.map((d) => d.it)))
          : null
      const current = valid ? vectorHits.filter((h) => valid.has(h.id)) : []
      raw = search(idx, q, {
        limit: 100,
        minScore: 0.01,
        includeInvalid: true,
        includeGroup: true,
        vectorHits: current,
      }).map((h) => ({ ...h.it, score: Number(h.score.toFixed(2)) }))
    }
    return { raw, withBy }
  }

  function list(q, vectorHits?) {
    const { raw, withBy } = prepare(q, vectorHits)
    return raw.map(withBy)
  }

  function previewNativeNotes(chatId, options) {
    const state = storage.snapshot()
    if (!state) return null
    const offset = Number.isSafeInteger(options?.offset) ? Math.max(0, options.offset) : 0
    const limit = Number.isSafeInteger(options?.limit)
      ? Math.min(100, Math.max(1, options.limit))
      : 100
    const now = Date.now()
    const owner = userOf(chatId)
    const items = state.items
      .filter(
        (item) =>
          !isSecretMemory(item) &&
          item.chatId === chatId &&
          item.scope !== 'group' &&
          !item.forgottenAt &&
          isCurrent(item, now) &&
          (!item.about || String(item.about) === owner) &&
          (!item.speaker || String(item.speaker) === owner) &&
          typeof item.id === 'string' &&
          typeof item.text === 'string' &&
          Number.isFinite(item.at),
      )
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    const page = items
      .slice(offset, offset + limit)
      .map(({ id, text, at }) => Object.freeze({ id, text, at }))
    return Object.freeze({
      items: Object.freeze(page),
      nextOffset: offset + page.length < items.length ? offset + page.length : null,
    })
  }

  function page(q, { limit = 60, offset = 0 }: PageOptions = {}, vectorHits) {
    const { raw, withBy } = prepare(q, vectorHits)
    const start = Math.max(0, Math.trunc(Number(offset) || 0))

    const take = Math.max(0, Math.min(1000, Math.trunc(Number(limit) || 0)))
    const slice = take ? raw.slice(start, start + take) : raw
    return {
      items: slice.map(withBy),
      total: raw.length,
      hasMore: start + slice.length < raw.length,
    }
  }

  function stats() {
    const state = load()
    const items = state.items
    const live = items.filter((m) => isCurrent(m))
    const factTierList = factTiers(getConfig().memory.tierDays)
    const assoc = state.assoc && typeof state.assoc === 'object' ? state.assoc : {}
    const assocEdges = Object.values(assoc).reduce(
      (n: number, list) => n + (Array.isArray(list) ? list.length : 0),
      0,
    )
    let vcount = 0
    try {
      vcount = vector && typeof vector.count === 'function' ? vector.count(items) : 0
    } catch {
      vcount = 0
    }
    let vstat = null
    try {
      vstat = vector && typeof vector.status === 'function' ? vector.status(items) : null
    } catch {
      vstat = null
    }
    const vecCfg = getConfig().memory?.vector || {}
    const vecMode = String(vecCfg.mode || (vecCfg.baseUrl ? 'remote' : 'local'))
    let vecReady = false
    if (vector) {
      if (typeof vector.ready === 'function') {
        try {
          vecReady = Boolean(vector.ready())
        } catch {
          vecReady = false
        }
      } else {
        vecReady = Boolean(vstat && vstat.configured)
      }
    }
    const vmodel = vector && typeof vector.modelStatus === 'function' ? vector.modelStatus() : null
    return {
      factTiers: factTierList,
      count: live.length,
      auto: live.filter((m) => m.source === 'auto').length,
      events: live.filter((m) => m.source === 'event').length,
      outdated: items.length - live.length,
      vector: vcount,
      vectorReady: vecReady,
      vectorMode: vecMode,
      vectorLastError: vstat?.lastError || '',
      vectorLastErrorAt: vstat?.lastErrorAt ?? null,
      vectorModel:
        vmodel ||
        (vstat
          ? { present: vecReady, running: false, error: String(vstat.lastError || '') }
          : null),
      vectorLocal: {
        wanted: vecCfg.enabled !== false && vecMode === 'local',
        ready: vecReady,
        enabled: vecCfg.enabled !== false,
      },
      assoc: Math.round(assocEdges / 2),
      assocAt: state.assocBuiltAt || 0,
      tierSince: live.filter((m) => m.tierSince).length,
    }
  }

  return { list, topicScore, previewNativeNotes, page, stats }
}
