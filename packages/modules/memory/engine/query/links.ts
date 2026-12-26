import { tokenize } from '../../../../../src/chat/memory-text.ts'
import type { MemoryItem } from '../../../../../src/types/memory.ts'
import { RELATED_LIMIT, ASSOC_LIMIT, isCurrent } from './facts.ts'

export function cleanRelated(items: MemoryItem[]) {
  const active = new Map(
    items.filter((m) => isCurrent(m) && m.kind !== 'seen').map((m) => [m.id, m]),
  )
  for (const m of items) {
    if (!Array.isArray(m.related)) continue
    m.related = [...new Set<string>(m.related)]
      .filter((id) => id !== m.id && active.has(m.id) && active.get(id)?.related?.includes(m.id))
      .slice(0, RELATED_LIMIT)
  }
  for (const m of items)
    if (m.related) m.related = m.related.filter((id) => active.get(id)?.related?.includes(m.id))
}

export function assocSignature(items, vectorIds) {
  const list = Array.isArray(items) ? items : []
  let h = 2166136261
  const mix = (text) => {
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
  }
  for (const m of list) mix(String(m.id) + '\u0001' + String(m.text || ''))

  const covered = [...(vectorIds || [])].map(String).sort()
  mix('\u0002' + covered.join(','))
  return `${list.length}:${covered.length}:${(h >>> 0).toString(36)}`
}

export function cleanAssocMap(map, items, limit = ASSOC_LIMIT) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {}
  const active = new Set(
    items.filter((m) => isCurrent(m) && m.kind !== 'seen').map((m) => String(m.id)),
  )
  const out: Record<string, any> = {}
  for (const [id, edges] of Object.entries(map)) {
    if (!active.has(String(id)) || !Array.isArray(edges)) continue
    const seen = new Set()
    const list = []
    for (const e of edges) {
      const other = Array.isArray(e) ? String(e[0] || '') : String(e?.id || '')
      const w = Math.max(0, Math.min(1, Number(Array.isArray(e) ? e[1] : e?.w) || 0))
      const walks = Math.max(0, Math.round(Number(Array.isArray(e) ? e[2] : e?.count) || 0))
      if (!other || other === id || seen.has(other) || !active.has(other)) continue

      const back = Array.isArray(map[other]) ? map[other] : []
      if (!back.some((x) => (Array.isArray(x) ? String(x[0]) : String(x?.id || '')) === id))
        continue
      seen.add(other)
      list.push([other, Math.round(w * 1000) / 1000, walks])
    }
    if (list.length) out[id] = list.sort((a, b) => b[1] - a[1]).slice(0, limit)
  }
  return out
}

export function similarity(a, b) {
  const A = new Set(tokenize(a))
  const B = new Set(tokenize(b))
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const t of A) if (B.has(t)) inter++
  return inter / (A.size + B.size - inter)
}

export function conflicting(a, b) {
  const x = String(a)
  const y = String(b)
  const count = (s) => (s.match(/[不没未别无非]/g) || []).length
  if (count(x) !== count(y)) return true
  const nums = (s) => (s.match(/\d+/g) || []).join(',')
  if (nums(x) && nums(y) && nums(x) !== nums(y)) return true
  let head = 0
  while (head < x.length && head < y.length && x[head] === y[head]) head++
  let tail = 0
  while (
    tail < x.length - head &&
    tail < y.length - head &&
    x[x.length - 1 - tail] === y[y.length - 1 - tail]
  )
    tail++
  return x.length - head - tail >= 1 && y.length - head - tail >= 1
}

export const sameFact = (a, b) => similarity(a, b) >= 0.6 && !conflicting(a, b)
