import { isSecretMemory } from '../memory-visibility.ts'
import type { MemoryItem, MemoryState } from '../../../types/memory.ts'

type Person = {
  name?: string
  alias?: string
  persona?: string
  style?: string
  handle?: string
  text?: string
  ownerFields?: string[]
  tagsBy?: string
  tags?: string[]
  at?: number
}
type Group = {
  name?: string
  vibe?: string
  topics?: string
  impression?: string
  updatedAt?: number
}
export type Impressions = {
  items: MemoryItem[]
  people: Record<string, Person>
  groups: Record<string, Group>
}

const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const numeric = (id: string) => /^\d+$/.test(id)

function fields(value, keys: string[]) {
  return Object.fromEntries(keys.filter((k) => clean(value?.[k])).map((k) => [k, clean(value[k])]))
}

function append(original: string, label: string, text: string) {
  if (original?.split('\n').some((line) => line === text || line === label + '：' + text))
    return original
  return [original, label + '：' + text].filter(Boolean).join('\n')
}

export function collectImpressions(state: MemoryState, blocked: Set<string>): Impressions {
  const people: Record<string, Person> = {}
  const groups: Record<string, Group> = {}
  for (const [id, p] of Object.entries<any>(state.profiles || {})) {
    if (!numeric(id) || blocked.has(id) || p?.noMemory) continue
    const row: Person = fields(p, ['alias', 'persona', 'style', 'handle', 'text'])
    if (Array.isArray(p?.tags)) {
      const tags = [...new Set<string>(p.tags.map(clean).filter(Boolean))]
      if (tags.length) row.tags = tags
    }
    if (p?.tagsBy === 'owner') row.tagsBy = 'owner'
    if (Array.isArray(p?.ownerFields)) {
      const keys = p.ownerFields.filter(
        (k) => ['alias', 'persona', 'style', 'handle', 'text'].includes(k) && row[k],
      )
      if (keys.length) row.ownerFields = keys
    }
    if (!Object.keys(row).length) continue
    if (Number.isFinite(p.at)) row.at = p.at
    people[id] = row
  }
  for (const [key, c] of Object.entries<any>(state.chats || {})) {
    const id = /^group:(\d+)$/.exec(key)?.[1]
    if (!id) continue
    const row: Group = fields(c, ['vibe', 'topics', 'impression'])
    if (!Object.keys(row).length) continue
    if (Number.isFinite(c.updatedAt)) row.updatedAt = c.updatedAt
    groups[id] = row
  }

  function add(key: string, label: string, raw: unknown, name = '') {
    const text = clean(raw)
    const match = /^(qq|private|group):(\d+)$/.exec(key)
    if (!text || !match) return
    const [, type, id] = match
    if (type === 'group') {
      const group = (groups[id] ||= {})
      group.impression = append(group.impression, label, text)
    } else if (!blocked.has(id) && !state.profiles?.[id]?.noMemory) {
      const person = (people[id] ||= {})
      person.text = append(person.text, label, text)
      if (clean(name)) person.name ||= clean(name)
    }
  }

  const now = Date.now()
  function impression(m) {
    if (
      isSecretMemory(m) ||
      m.invalidAt ||
      m.archivedAt ||
      m.supersededBy ||
      m.kind === 'seen' ||
      (m.validUntil && m.validUntil <= now) ||
      m.validFrom > now
    )
      return
    const chat = clean(m.chatId)
    if (chat.startsWith('private:') && blocked.has(chat.slice(8))) return
    if (m.scope === 'group') {
      if (!m.about && chat.startsWith('group:')) add(chat, '长期印象', m.text)
    } else if (m.about) add('qq:' + m.about, '长期印象', m.text, m.aboutName)
    else if (chat.startsWith('private:')) add(chat, '长期印象', m.text)
  }
  const items: MemoryItem[] = []
  for (const m of state.items) {
    if (m.forgottenAt || blocked.has(String(m.about)) || blocked.has(String(m.speaker))) continue
    const summary = m.source === 'abstract' || (m.source === 'gist' && m.tier === 0)
    if (summary && !isSecretMemory(m)) {
      impression(m)
      continue
    }
    if (
      !clean(m.text) ||
      m.source === 'owner-binding' ||
      m.source === 'seed' ||
      m.source === 'diary' ||
      (m.source === 'gist' && !summary) ||
      m.invalidAt ||
      m.archivedAt ||
      m.supersededBy ||
      (m.validUntil && m.validUntil <= now)
    )
      continue
    const chat = clean(m.chatId)
    if (m.chatId && !/^(private|group):\d+$/.test(chat)) continue
    if (chat.startsWith('private:') && blocked.has(chat.slice(8))) continue
    if (m.scope === 'group' && !chat.startsWith('group:')) continue
    const item: MemoryItem = {
      id: m.id,
      text: m.text,
      ...fields(m, ['source', 'kind', 'scope', 'aboutName', 'status']),
    }
    if (chat) item.chatId = chat
    if (m.kind === 'seen') item.meta = fields(m.meta, ['platform', 'id', 'title', 'url', 'author'])
    if (m.about && !numeric(String(m.about))) continue
    for (const k of ['about', 'speaker']) if (numeric(String(m[k]))) item[k] = String(m[k])
    for (const k of ['at', 'saidAt', 'importance', 'validFrom', 'validUntil', 'hits', 'lastHit'])
      if (Number.isFinite(m[k])) item[k] = m[k]
    if (typeof m.tier === 'string' || Number.isFinite(m.tier)) item.tier = m.tier
    if (Array.isArray(m.tags)) item.tags = m.tags.map(clean).filter(Boolean)
    const cls = clean(m.cls)
    if (cls) item.cls = cls
    if (typeof m.pin === 'boolean') item.pin = m.pin
    if (Number.isFinite(m.pinOrder)) item.pinOrder = m.pinOrder
    items.push(item)
  }
  for (const g of state.gists || []) {
    if (!g.forgottenAt && g.kind === 'gist' && g.level === 2) impression(g)
  }
  for (const [key, list] of Object.entries(state.insights || {})) {
    if (Array.isArray(list)) for (const item of list) add(key, '相处经验', item?.text)
  }
  for (const [key, list] of Object.entries(state.styles || {})) {
    if (Array.isArray(list)) add(key, '交流偏好', list.map(clean).filter(Boolean).join('、'))
  }
  for (const r of Array.isArray(state.relations) ? state.relations : []) {
    if (
      !r ||
      r.forgottenAt ||
      r.invalidAt ||
      [r.speaker, r.subjQq, r.objQq].some((id) => blocked.has(String(id)))
    )
      continue
    const text = [r.subj, r.pred, r.obj].map(clean)
    if (!text.every(Boolean)) continue
    for (const id of new Set([r.subjQq, r.objQq]))
      if (numeric(String(id))) add('qq:' + id, '人物关系', text.join(''))
  }
  for (const [id, person] of Object.entries(people)) {
    person.name =
      clean(state.profiles?.[id]?.name) || person.name || clean(state.insightNames?.['qq:' + id])
  }
  for (const [id, group] of Object.entries(groups)) {
    const key = 'group:' + id
    group.name = clean(state.chats?.[key]?.name) || clean(state.insightNames?.[key])
  }
  return { people, groups, items }
}
