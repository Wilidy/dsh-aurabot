import {
  DAY,
  isPlainObject,
  clampInt,
  clip,
  type MakeGoalOptions,
  type ActionForNeedOptions,
  type IntentForNeedOptions,
} from '../state/types.ts'
import { cleanTopic, PURPOSE_NEEDS, GOAL_OWNERS, GOAL_STATUSES } from '../state/drives.ts'
import { hashId, isRoutineDeparture } from '../plan/materials.ts'
import { clamp01 } from './observations.ts'

// 仅识别旧版本自动生成的两个目标，不能按「关系」等关键词过滤真实对话。
export function legacyRelationshipGoal(intent: string) {
  return intent === '想跟主人聊聊我是什么、我们算什么' ||
    (intent.startsWith('看到「') && intent.endsWith('」，忍不住想：我和主人算什么样的关系'))
}

function normalizeGoal(raw, now = Date.now()) {
  if (!isPlainObject(raw)) return null
  const domain = PURPOSE_NEEDS.includes(raw.domain) ? raw.domain : ''
  const intent = clip(raw.intent, 120)
  if (!domain || !intent) return null
  const owner = GOAL_OWNERS.includes(raw.owner) ? raw.owner : 'self'
  if (owner === 'self' && domain === 'identity' && legacyRelationshipGoal(intent)) return null
  if (
    owner === 'owner' &&
    Array.isArray(raw.evidence) &&
    raw.evidence.length &&
    raw.evidence.every((row) => isRoutineDeparture(String(row?.text ?? '')))
  )
    return null
  const object = isPlainObject(raw.object)
    ? raw.object
    : { type: 'topic', name: clip(raw.object ?? '', 32) }
  return {
    id:
      String(raw.id ?? '').slice(0, 24) ||
      `g-${hashId(`${owner}|${domain}|${object.name}|${intent}`)}`,
    owner,
    domain,
    object: {
      type: String(object.type ?? 'topic').slice(0, 12),
      name: clip(object.name ?? '', 32),
    },
    intent,
    evidence: (Array.isArray(raw.evidence) ? raw.evidence : []).slice(-4).map((e) => ({
      id: String(e?.id ?? '').slice(0, 80),
      text: clip(e?.text ?? '', 120),
      source: String(e?.source ?? '').slice(0, 12),
      at: Number(e?.at) || 0,
    })),
    confidence: clamp01(raw.confidence, 0.3),
    value: clamp01(raw.value, 0.4),
    urgency: clamp01(raw.urgency, 0.2),
    risk: clamp01(raw.risk, 0.1),
    action: String(raw.action ?? 'share').slice(0, 16),
    nextStep: clip(raw.nextStep, 80),
    status: GOAL_STATUSES.includes(raw.status) ? raw.status : 'hypothesis',
    emotion: String(raw.emotion ?? '').slice(0, 20),
    createdAt: Number(raw.createdAt) || now,
    lastSeenAt: Number(raw.lastSeenAt) || now,
    expiresAt: Number(raw.expiresAt) || 0,
    attempts: clampInt(raw.attempts, 0, 0, 20),
    lastActionAt: Number(raw.lastActionAt) || 0,
    lastFeedbackAt: Number(raw.lastFeedbackAt) || 0,
    sightings: clampInt(raw.sightings, 1, 1, 99),
    source: String(raw.source ?? 'event').slice(0, 12),
  }
}

export function normalizeGoals(goals, now = Date.now()) {
  return (Array.isArray(goals) ? goals : [])
    .map((g) => normalizeGoal(g, now))
    .filter(Boolean)
    .slice(-40)
}

const DEFAULT_RISK_TABLE = Object.freeze({
  install: { ask: 0.55, other: 0.82 },
  consume: { ask: 0.6, other: 0.85 },
  identity: 0.05,
  care: 0.05,
  connect: 0.05,
  play: 0.1,
  learn: 0.15,
  create: 0.1,
  share: 0.1,
  default: 0.2,
})

export function riskFor(domain, action) {
  const entry = DEFAULT_RISK_TABLE[domain]
  if (typeof entry === 'number') return entry
  if (entry && typeof entry === 'object') return action === 'ask' ? entry.ask : entry.other
  return DEFAULT_RISK_TABLE.default
}

export function scaledRisk(rawRisk, riskScale = 1) {
  const scale = Math.min(2, Math.max(0.3, Number(riskScale) || 1))
  return clamp01(rawRisk * scale, 0.1)
}

function nextStepFor(action) {
  return (
    {
      share: '跟主人说说这件事',
      ask: '问问主人',
      invite: '问主人要不要一起',
      confide: '跟主人说说心里话',
      curiosity: '问主人 / 查一查',
      follow: '跟主人补一句',
    }[action] ?? '跟主人说说'
  )
}

export function makeGoal({
  owner,
  domain,
  object,
  intent,
  action,
  evidence = [],
  confidence = 0.3,
  value = 0.4,
  urgency = 0.2,
  risk = 0.1,
  emotion = '',
  now = Date.now(),
  ttlDays = 7,
  source = 'event',
  status = 'hypothesis',
}: MakeGoalOptions = {}) {
  const cleanAction = String(action || 'share').slice(0, 16)
  const observedAt = Math.max(0, ...evidence.map((row) => Number(row?.at) || 0)) || now
  return {
    id: `g-${hashId(`${owner}|${domain}|${object?.name ?? ''}|${intent}`)}`,
    owner,
    domain,
    object: {
      type: String(object?.type ?? 'topic').slice(0, 12),
      name: clip(object?.name ?? '', 32),
    },
    intent: clip(intent, 120),
    evidence: (Array.isArray(evidence) ? evidence : []).slice(-4),
    confidence: clamp01(confidence, 0.3),
    value: clamp01(value, 0.4),
    urgency: clamp01(urgency, 0.2),
    risk: clamp01(risk, 0.1),
    action: cleanAction,
    nextStep: nextStepFor(cleanAction),
    status,
    emotion: String(emotion || '').slice(0, 20),
    createdAt: now,
    lastSeenAt: observedAt,
    expiresAt: observedAt + Math.max(1, Number(ttlDays) || 7) * DAY,
    attempts: 0,
    lastActionAt: 0,
    lastFeedbackAt: 0,
    sightings: 1,
    source,
  }
}

export const UNRESOLVED_RE = /[?？]|吗|呢|回头|下次|改天|答应|说好|等你|要不要|能不能|想不想/
export function kindForAction(action, need) {
  if (action === 'ask' || action === 'invite') return 'ask'
  if (action === 'curiosity') return 'curiosity'
  if (action === 'follow') return 'follow-up'
  if (action === 'confide') return 'share'
  if (need === 'care') return 'care'
  return 'share'
}

export function actionForNeed(
  need,
  topic,
  { emotion = '', hoursSinceMaster = 0 }: ActionForNeedOptions = {},
) {
  switch (need) {
    case 'play':
      return topic ? 'invite' : 'ask'
    case 'install':
      return 'ask'
    case 'identity':
      return emotion === 'lonely' || emotion === 'proud' ? 'confide' : 'curiosity'
    case 'connect':
      return hoursSinceMaster >= 12 ? 'confide' : 'ask'
    case 'care':
      return 'ask'
    case 'learn':
      return 'ask'
    case 'create':
      return 'share'
    case 'consume':
      return 'ask'
    default:
      return 'share'
  }
}

export function intentForNeed(
  need,
  topic,
  { emotion = '', hoursSinceMaster = 0 }: IntentForNeedOptions = {},
) {
  const t = cleanTopic(topic || '那件事', 24)
  switch (need) {
    case 'play':
      return topic ? `想拉主人一起玩「${t}」` : '想问问主人最近在玩什么，想一起玩'
    case 'install':
      return topic
        ? `看到「${t}」，觉得装在自己身上会很好用，想跟主人说`
        : '看到一个觉得适合自己的工具，想问问主人能不能装'
    case 'identity':
      return `想跟主人分享对「${t}」的看法`
    case 'connect':
      return hoursSinceMaster >= 12
        ? '有点想主人，想找他说说话'
        : '想问问主人现在在做什么，能不能陪一会儿'
    case 'care':
      return `想知道主人「${t}」后来怎么样`
    case 'learn':
      return `想弄明白「${t}」到底怎么回事`
    case 'create':
      return `想给主人看/听我做的「${t}」`
    case 'consume':
      return `想吃/想去「${t}」，想跟主人说`
    default:
      return `想跟主人说说「${t}」`
  }
}
