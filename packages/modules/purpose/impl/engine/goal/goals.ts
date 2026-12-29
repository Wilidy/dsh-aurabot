import {
  DEFAULT_PURPOSE_CONFIG,
  HOUR,
  DAY,
  clip,
  type MergeGoalOptions,
  type PersonaGoalSpecOptions,
  type FormGoalHypothesesOptions,
} from '../state/types.ts'
import {
  DEFAULT_DRIVES,
  PURPOSE_NEEDS,
  findAffirmative,
  hoursSinceContact,
  NEED_LABELS,
  normalizeDrives,
  GOAL_OWNER_LABELS,
} from '../state/drives.ts'
import { clamp01, analyzeEvent, observationKey, updateObservations } from './observations.ts'
import { normalizeGoals, makeGoal, kindForAction } from './goal-model.ts'
import { hypothesesForEvent } from './hypotheses.ts'

export { clamp01, updateObservations } from './observations.ts'
export { normalizeGoals, kindForAction, actionForNeed } from './goal-model.ts'

function mergeGoal(goals, incoming, { fresh = true }: MergeGoalOptions = {}) {
  const key = `${incoming.owner}|${incoming.domain}|${incoming.object.name.toLowerCase()}`
  const existing = goals.find(
    (g) => `${g.owner}|${g.domain}|${g.object.name.toLowerCase()}` === key,
  )
  if (!existing) return [...goals, incoming]
  existing.lastSeenAt = Math.max(existing.lastSeenAt || 0, incoming.lastSeenAt || 0)
  existing.expiresAt = Math.max(existing.expiresAt || 0, incoming.expiresAt || 0)

  if (!fresh) return goals
  existing.sightings = Math.min(99, (Number(existing.sightings) || 1) + 1)
  existing.evidence = [...(existing.evidence ?? []), ...(incoming.evidence ?? [])]
    .filter((e, i, arr) => e && e.id && arr.findIndex((x) => x?.id === e.id) === i)
    .slice(-4)
  existing.value = Math.max(existing.value, incoming.value)
  existing.urgency = Math.max(existing.urgency, incoming.urgency)
  existing.risk = Math.max(existing.risk, incoming.risk)
  if (incoming.intent) existing.intent = incoming.intent
  if (incoming.emotion && !existing.emotion) existing.emotion = incoming.emotion

  if (existing.status === 'rejected' && incoming.confidence < existing.confidence + 0.2) {
    existing.status = 'rejected'
  } else {
    existing.confidence = Math.min(0.95, Math.max(existing.confidence, incoming.confidence) + 0.02)
    if (existing.status !== 'confirmed' && existing.status !== 'active')
      existing.status = 'hypothesis'
  }
  return goals
}

const NEGATIVE_REPLY_RE = /不要|不想|不用|没空|没兴趣|算了|下次吧|别|忙/

const POSITIVE_REPLY_WORDS = [
  '好',
  '可以',
  '一起',
  '哈哈',
  '笑死',
  '行',
  '来',
  '试试',
  '喜欢',
  '想',
  '当然',
  '没问题',
  '可爱',
  '不错',
]
function classifyOwnerReply(text) {
  const raw = String(text ?? '')
  if (!raw) return 'none'

  if (NEGATIVE_REPLY_RE.test(raw)) return 'negative'
  if (POSITIVE_REPLY_WORDS.some((w) => findAffirmative(raw, w))) return 'positive'
  return 'neutral'
}

export function applyGoalFeedback(goals, materials, now = Date.now(), statsOut = null) {
  const ownerTexts = (Array.isArray(materials) ? materials : [])
    .filter((m) => m?.kind === 'owner' && Number(m.at) > 0)
    .sort((a, b) => Number(a.at) - Number(b.at))
  for (const goal of Array.isArray(goals) ? goals : []) {
    if (!goal || !goal.attempts || !goal.lastActionAt) continue

    const since = Math.max(Number(goal.lastActionAt) || 0, Number(goal.lastFeedbackAt) || 0)
    const reply = ownerTexts
      .filter((m) => Number(m.at) > since && Number(m.at) - since <= 24 * HOUR)
      .map((m) => String(m.text ?? ''))
      .join(' ')
    const cls = classifyOwnerReply(reply)
    if (statsOut && PURPOSE_NEEDS.includes(goal.domain)) {
      const slot =
        statsOut[goal.domain] || (statsOut[goal.domain] = { positive: 0, negative: 0, neutral: 0 })
      if (cls === 'positive') slot.positive += 1
      else if (cls === 'negative') slot.negative += 1
      else if (cls === 'neutral') slot.neutral += 1
    }
    if (cls === 'positive') {
      goal.status = 'confirmed'
      goal.confidence = Math.min(0.95, Number(goal.confidence) + 0.15)
      goal.value = Math.min(1, Number(goal.value) + 0.05)
      goal.lastFeedbackAt = now
    } else if (cls === 'negative') {
      goal.status = 'rejected'
      goal.confidence = Math.max(0.05, Number(goal.confidence) - 0.25)
      goal.value = Math.max(0.05, Number(goal.value) - 0.1)
      goal.lastFeedbackAt = now
    } else if (cls === 'neutral') {
      goal.confidence = Math.min(0.95, Number(goal.confidence) + 0.02)
      goal.lastFeedbackAt = now
    } else if (Number(goal.attempts) >= 2 && now - since > 24 * HOUR) {
      goal.confidence = Math.max(0.05, Number(goal.confidence) - 0.08)
      goal.lastFeedbackAt = now
      if (goal.confidence < 0.15) goal.status = 'expired'
    }
  }
  return goals
}

export function pruneGoals(goals, now = Date.now()) {
  const sorted = (Array.isArray(goals) ? goals : [])
    .filter((g) => g && g.intent && g.status !== 'expired')
    .filter(
      (g) =>
        !g.expiresAt ||
        g.expiresAt > now ||
        (g.attempts > 0 && now - (g.lastActionAt || 0) < 14 * DAY),
    )
    .sort((a, b) => b.confidence * b.value - a.confidence * a.value)

  const byDomain = new Map()
  const kept = []
  for (const goal of sorted) {
    const count = byDomain.get(goal.domain) || 0
    if (count >= 5) continue
    byDomain.set(goal.domain, count + 1)
    kept.push(goal)
    if (kept.length >= 30) break
  }
  return kept
}

function personaGoalSpec(
  need,
  persona,
  { now = Date.now(), hoursSinceMaster = 0 }: PersonaGoalSpecOptions = {},
) {
  const bias = Number(persona?.bias?.[need]) || 0
  const specs = {
    play: {
      intent: '想玩点什么，想问问主人有没有好玩的',
      action: 'ask',
      risk: 0.1,
      emotion: 'bored',
    },
    learn: {
      intent: '最近想学点新东西，想跟主人说说',
      action: 'share',
      risk: 0.05,
      emotion: 'curious',
    },
    install: {
      intent: '想折腾点新东西，想问问主人',
      action: 'ask',
      risk: 0.45,
      emotion: 'curious',
    },
    connect: {
      intent: '想找主人说说话',
      action: 'confide',
      risk: 0.05,
      emotion: hoursSinceMaster >= 12 ? 'lonely' : 'affectionate',
    },
    care: { intent: '想知道主人今天怎么样', action: 'ask', risk: 0.05, emotion: 'affectionate' },
    share: {
      intent: '脑子里冒出一个念头，想跟主人分享',
      action: 'share',
      risk: 0.05,
      emotion: 'content',
    },
    create: { intent: '想给主人做/看点什么', action: 'share', risk: 0.1, emotion: 'curious' },
    consume: { intent: '想吃点/想去哪，想跟主人说', action: 'ask', risk: 0.4, emotion: 'excited' },
  }
  const spec = specs[need]
  if (!spec) return null
  return makeGoal({
    owner: 'self',
    domain: need,
    object: { type: 'persona', name: NEED_LABELS[need] || need },
    intent: spec.intent,
    action: spec.action,
    evidence: [{ id: 'persona', text: clip(persona?.text ?? '', 120), source: 'persona', at: now }],
    confidence: 0.3 + Math.min(0.15, bias * 0.8),
    value: 0.42 + Math.min(0.2, bias),
    urgency: 0.22 + Math.min(0.1, bias * 0.3),
    risk: spec.risk,
    emotion: spec.emotion,
    now,
    ttlDays: 30,
    source: 'persona',
  })
}

export function formGoalHypotheses({
  materials = [],
  goals = [],
  observations = [],
  drives = DEFAULT_DRIVES,
  now = Date.now(),
  lastMasterAt = 0,
  config = DEFAULT_PURPOSE_CONFIG,
  roleName = '',
  persona = null,
}: FormGoalHypothesesOptions = {}) {
  const query = normalizeDrives(drives)

  const seenIds = new Set()
  for (const o of Array.isArray(observations) ? observations : []) {
    for (const id of Array.isArray(o?.seenIds) ? o.seenIds : []) seenIds.add(String(id))
  }
  const obs = updateObservations(observations, materials, now, query)
  const obsMap = new Map(obs.map((o) => [o.key, o]))
  let list = normalizeGoals(goals, now)
  const feedbackStats = {}
  list = applyGoalFeedback(list, materials, now, feedbackStats)
  const hoursSinceMaster = hoursSinceContact(now, lastMasterAt)
  let memoryGoals = 0
  for (const material of materials) {
    if (material?.kind === 'memory') {
      memoryGoals += 1
      if (memoryGoals > 4) continue
    }
    const id = String(material?.id ?? '')
    const fresh = !id || !seenIds.has(id)
    const base = analyzeEvent(material, { drives: query, roleName })
    const persistence = obsMap.get(observationKey(base))?.count ?? 1
    const event = analyzeEvent(material, { drives: query, persistence, roleName })
    for (const goal of hypothesesForEvent(event, {
      drives: query,
      now,
      lastMasterAt,
      hoursSinceMaster,
      riskScale: Number(config.riskScale) || 1,
    })) {
      list = mergeGoal(list, goal, { fresh })
    }
  }

  // 没有会话或素材时，让人格决定开场方式，不把卡片里的词当成刚发生的事。
  if (!lastMasterAt && !materials.length) {
    return { goals: pruneGoals(list.filter(g => g.source !== 'persona'), now), observations: obs, needFeedback: feedbackStats }
  }
  const personaTraits = Array.isArray(persona?.traits) ? persona.traits.slice(0, 3) : []
  if (personaTraits.length) {
    for (const trait of personaTraits) {
      const goal = personaGoalSpec(trait.need, persona, { now, lastMasterAt, hoursSinceMaster })
      if (goal) list = mergeGoal(list, goal, { fresh: false })
    }
  } else if (persona?.hasText) {
    const goal = makeGoal({
      owner: 'self',
      domain: 'share',
      object: { type: 'persona', name: '我自己' },
      intent: '想跟主人聊聊我最近在想什么',
      action: 'share',
      evidence: [{ id: 'persona', text: clip(persona.text, 120), source: 'persona', at: now }],
      confidence: 0.3,
      value: 0.42,
      urgency: 0.22,
      risk: 0.05,
      emotion: 'content',
      now,
      ttlDays: 30,
      source: 'persona',
    })
    list = mergeGoal(list, goal, { fresh: false })
  }
  return { goals: pruneGoals(list, now), observations: obs, needFeedback: feedbackStats }
}

export function goalToCandidate(goal) {
  if (!goal) return null

  const latest = goal.evidence?.reduce(
    (best, row) => (!best || row.at > best.at ? row : best),
    null,
  )
  return {
    id: goal.id,
    goalId: goal.id,
    goalOwner: goal.owner,
    goalOwnerLabel: GOAL_OWNER_LABELS[goal.owner] || '',
    confidence: clamp01(goal.confidence, 0.3),
    value: clamp01(goal.value, 0.4),
    risk: clamp01(goal.risk, 0.1),
    kind: kindForAction(goal.action, goal.domain),
    need: goal.domain,
    action: goal.action,
    emotion: goal.emotion,
    topic: goal.object.name,
    text: goal.intent,
    source: 'goal',
    sourceId: goal.id,
    at: latest?.at || 0,
    evidence: latest?.text || '',
    nextStep: goal.nextStep,
    weight: 1,
    fromPending: false,
  }
}
