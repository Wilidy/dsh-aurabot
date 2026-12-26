import { DAY, isPlainObject, clampInt, clip, type AnalyzeEventOptions } from '../state/types.ts'
import {
  isNegated,
  QUESTION_RE,
  POSITIVE_RE,
  NEGATIVE_RE,
  DEFAULT_DRIVES,
  needAffinity,
  topNeedOf,
  cleanTopic,
  extractTopic,
  PURPOSE_NEEDS,
  GOAL_OWNERS,
} from '../state/drives.ts'

export function clamp01(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback
}

function detectStance(text) {
  const raw = String(text ?? '')
  const wantMatch = /想玩|想吃|想买|想去|想要|好想|想试试|想学|求推荐|求带|打算|准备/.exec(raw)
  if (wantMatch && !isNegated(raw, wantMatch.index)) return 'want'
  if (/好用|推荐|神器|厉害|不错|值得|真香/.test(raw)) return 'praise'
  if (QUESTION_RE.test(raw)) return 'question'
  if (/看到|听说|刷到|发现|有人/.test(raw)) return 'report'
  if (POSITIVE_RE.test(raw)) return 'positive'
  if (NEGATIVE_RE.test(raw)) return 'negative'
  return 'mention'
}

function subjectOf(material) {
  if (material?.kind === 'owner') return 'owner'
  if (material?.kind === 'self' || material?.kind === 'thought' || material?.kind === 'memory')
    return 'self'
  if (material?.kind === 'member') return 'member'
  if (material?.kind === 'video' || material?.kind === 'dynamic') return 'media'
  return 'media'
}

export function analyzeEvent(
  material,
  { drives = DEFAULT_DRIVES, persistence = 1, roleName = '' }: AnalyzeEventOptions = {},
) {
  const text = `${material?.title ?? ''} ${material?.text ?? ''} ${material?.quote ?? ''}`
  const affinity = material?.needAffinity ?? needAffinity(text, roleName)
  const domain = topNeedOf(affinity, drives)
  const subject = subjectOf(material)
  const addressed = Boolean(roleName && String(material?.text ?? '').includes(roleName))
  const selfRelevance =
    subject === 'self'
      ? 1
      : material?.selfRef
        ? 0.8
        : addressed
          ? 0.6
          : subject === 'owner'
            ? 0.35
            : 0.2
  const stance = detectStance(text)
  const credibility =
    subject === 'owner' ? 0.9 : subject === 'self' ? 0.8 : material?.source === 'feed' ? 0.55 : 0.45
  const objectName = cleanTopic(material?.topic || extractTopic(text), 32)
  const objectType =
    domain === 'play'
      ? 'game'
      : domain === 'install'
        ? 'plugin'
        : domain === 'identity'
          ? 'relationship'
          : domain === 'care'
            ? 'plan'
            : 'topic'
  return {
    material,
    text,
    affinity,
    domain,
    subject,
    addressed,
    selfRelevance,
    stance,
    credibility,
    persistence: Math.max(1, Number(persistence) || 1),
    object: { type: objectType, name: objectName },
  }
}

export function observationKey(event) {
  return `${event.domain}|${event.object.name.toLowerCase()}`
}

export function updateObservations(
  observations,
  materials,
  now = Date.now(),
  drives = DEFAULT_DRIVES,
) {
  const map = new Map()
  for (const raw of Array.isArray(observations) ? observations : []) {
    if (!isPlainObject(raw) || !raw.key) continue
    map.set(String(raw.key), {
      key: String(raw.key),
      domain: PURPOSE_NEEDS.includes(raw.domain) ? raw.domain : 'share',
      object: clip(raw.object ?? '', 32),
      count: clampInt(raw.count, 0, 0, 99),
      firstAt: Number(raw.firstAt) || now,
      lastAt: Number(raw.lastAt) || 0,
      subjects: (Array.isArray(raw.subjects) ? raw.subjects : [])
        .filter((s) => GOAL_OWNERS.includes(s))
        .slice(0, 8),
      positive: clampInt(raw.positive, 0, 0, 99),
      negative: clampInt(raw.negative, 0, 0, 99),
      seenIds: (Array.isArray(raw.seenIds) ? raw.seenIds : []).map(String).slice(-40),
    })
  }
  for (const material of Array.isArray(materials) ? materials : []) {
    const event = analyzeEvent(material, { drives })
    const key = observationKey(event)
    const entry = map.get(key) ?? {
      key,
      domain: event.domain,
      object: event.object.name,
      count: 0,
      firstAt: now,
      lastAt: 0,
      subjects: [],
      positive: 0,
      negative: 0,
      seenIds: [],
    }
    const id = String(material?.id ?? '').slice(0, 80)
    if (id && entry.seenIds.includes(id)) {
      entry.lastAt = Math.max(entry.lastAt, Number(material?.at) || now)
      map.set(key, entry)
      continue
    }
    entry.count = Math.min(99, (Number(entry.count) || 0) + 1)
    entry.lastAt = Math.max(entry.lastAt, Number(material?.at) || now)
    if (!entry.subjects.includes(event.subject)) entry.subjects.push(event.subject)
    if (event.stance === 'praise' || event.stance === 'positive') entry.positive += 1
    if (event.stance === 'negative') entry.negative += 1
    if (id) entry.seenIds = [...entry.seenIds, id].slice(-40)
    map.set(key, entry)
  }
  const cutoff = now - 30 * DAY
  return [...map.values()]
    .filter((o) => o.lastAt >= cutoff)
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, 80)
}
