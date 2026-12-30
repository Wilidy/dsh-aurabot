import { normalizeMotives } from '../state/motivation.ts'
import {
  parseClock,
  normalizeCounts,
  normalizeReplyHours,
} from '../../../../../../src/core/support/time/clock.ts'
import {
  PURPOSE_STATE_VERSION,
  DEFAULT_PURPOSE_CONFIG,
  MINUTE,
  HOUR,
  isPlainObject,
  clampInt,
  clip,
  type NormalizePurposeConfigOptions,
} from '../state/types.ts'
import { clamp01, normalizeGoals, updateObservations } from '../goal/goals.ts'
import { legacyRelationshipGoal } from '../goal/goal-model.ts'
import {
  DEFAULT_DRIVES,
  PURPOSE_NEEDS,
  GOAL_OWNERS,
  normalizeDrives,
  normalizeMoods,
} from '../state/drives.ts'
import { hashId } from './materials.ts'

export function localDateKey(at = Date.now()) {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function normalizePurposeConfig(
  input: Record<string, any> = {},
  { ownerQQ = '' }: NormalizePurposeConfigOptions = {},
) {
  const src = isPlainObject(input) ? input : {}
  const fallbackOwner = String(ownerQQ ?? '')
    .replace(/[^\d]/g, '')
    .slice(0, 12)
  const rawOwner = String(src.ownerUin ?? '')
    .replace(/[^\d]/g, '')
    .slice(0, 12)
  const gapMinMs = clampInt(src.gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMinMs, 5 * MINUTE, 24 * HOUR)
  const gapMaxMs = clampInt(
    src.gapMaxMs,
    Math.max(gapMinMs, DEFAULT_PURPOSE_CONFIG.gapMaxMs),
    gapMinMs,
    24 * HOUR,
  )
  return {
    enabled: src.enabled !== false,
    ownerUin: rawOwner || fallbackOwner,
    gapMinMs,
    gapMaxMs,
    initialDelayMinMs: clampInt(
      src.initialDelayMinMs,
      DEFAULT_PURPOSE_CONFIG.initialDelayMinMs,
      MINUTE,
      12 * HOUR,
    ),

    dailyMax: clampInt(src.dailyMax, DEFAULT_PURPOSE_CONFIG.dailyMax, 0, 24),
    quietStart: parseClock(src.quietStart, DEFAULT_PURPOSE_CONFIG.quietStart).text,
    quietEnd: parseClock(src.quietEnd, DEFAULT_PURPOSE_CONFIG.quietEnd).text,
    idleThresholdMs: clampInt(
      src.idleThresholdMs,
      DEFAULT_PURPOSE_CONFIG.idleThresholdMs,
      0,
      12 * HOUR,
    ),
    materialWindowHours: clampInt(
      src.materialWindowHours,
      DEFAULT_PURPOSE_CONFIG.materialWindowHours,
      1,
      24 * 14,
    ),
    feedWindowDays: clampInt(src.feedWindowDays, DEFAULT_PURPOSE_CONFIG.feedWindowDays, 1, 60),
    maxMaterials: clampInt(src.maxMaterials, DEFAULT_PURPOSE_CONFIG.maxMaterials, 6, 80),
    minMaterials: clampInt(src.minMaterials, DEFAULT_PURPOSE_CONFIG.minMaterials, 0, 20),
    retryMs: clampInt(src.retryMs, DEFAULT_PURPOSE_CONFIG.retryMs, MINUTE, 6 * HOUR),
    maxAttempts: clampInt(src.maxAttempts, DEFAULT_PURPOSE_CONFIG.maxAttempts, 1, 10),
    historyLimit: clampInt(src.historyLimit, DEFAULT_PURPOSE_CONFIG.historyLimit, 10, 200),
    pendingTtlDays: clampInt(src.pendingTtlDays, DEFAULT_PURPOSE_CONFIG.pendingTtlDays, 1, 90),
    maxCandidates: clampInt(src.maxCandidates, DEFAULT_PURPOSE_CONFIG.maxCandidates, 3, 10),
    promptMaxChars: clampInt(
      src.promptMaxChars,
      DEFAULT_PURPOSE_CONFIG.promptMaxChars,
      4000,
      30000,
    ),
    pendingShareProbability: clamp01(
      src.pendingShareProbability,
      DEFAULT_PURPOSE_CONFIG.pendingShareProbability,
    ),
    lonelyEmotionWeight: Math.min(
      2,
      Math.max(1, Number(src.lonelyEmotionWeight) || DEFAULT_PURPOSE_CONFIG.lonelyEmotionWeight),
    ),
    enviousEmotionWeight: Math.min(
      2,
      Math.max(1, Number(src.enviousEmotionWeight) || DEFAULT_PURPOSE_CONFIG.enviousEmotionWeight),
    ),
    needRepeatPenalty: Math.min(
      1,
      Math.max(0.3, Number(src.needRepeatPenalty) || DEFAULT_PURPOSE_CONFIG.needRepeatPenalty),
    ),
    needRepeatPenalty2: Math.min(
      1,
      Math.max(0.3, Number(src.needRepeatPenalty2) || DEFAULT_PURPOSE_CONFIG.needRepeatPenalty2),
    ),
    driveHalfLifeHours: clampInt(
      src.driveHalfLifeHours,
      DEFAULT_PURPOSE_CONFIG.driveHalfLifeHours,
      1,
      72,
    ),
    riskScale: Math.min(2, Math.max(0.3, Number(src.riskScale) || 1)),
  }
}

export function createPurposeState(now = Date.now()) {
  return {
    version: PURPOSE_STATE_VERSION,
    day: localDateKey(now),
    countToday: 0,
    socialDay: '',
    lastInboundAt: 0,
    lastRunAt: 0,
    lastAttemptAt: 0,
    lastSentAt: 0,
    lastOutcome: '',
    lastPurpose: '',
    lastText: '',
    nextFireAt: 0,
    attempts: 0,
    motives: normalizeMotives([], now),
    lastDecision: '',
    waitForInboundAt: 0,

    drives: { ...DEFAULT_DRIVES },
    drivesAt: now,

    replyHours: new Array(24).fill(0),
    replyWeekday: new Array(7).fill(0),
    replyHoursSeen: [],

    needFeedback: {},
    lastEmotion: '',
    lastEmotionText: '',

    moods: {},
    moodsAt: 0,
    moodsMigratedAt: 0,
    lastGoalId: '',

    lastMaterialCount: 0,
    lastCandidateCount: 0,

    goals: [],
    observations: [],
    pending: [],
    history: [],
    lastSkip: null,
  }
}

function normalizeHistoryEntry(raw) {
  if (!isPlainObject(raw)) return null
  const at = Number(raw.at) || 0
  if (!at) return null
  return {
    at,
    decision: clip(raw.decision, 20),
    outcome: String(raw.outcome ?? '').slice(0, 20),
    kind: String(raw.kind ?? '').slice(0, 20),
    need: PURPOSE_NEEDS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    purpose: clip(raw.purpose, 120),
    text: clip(raw.text, 200),
    planned: clip(raw.planned, 120),
    sourceId: clip(raw.sourceId, 80),
    goalId: String(raw.goalId ?? '').slice(0, 24),
    goalOwner: GOAL_OWNERS.includes(raw.goalOwner) ? raw.goalOwner : '',
    confidence: Number.isFinite(Number(raw.confidence)) ? clamp01(raw.confidence, 0) : null,
  }
}

function normalizePendingEntry(raw) {
  if (!isPlainObject(raw)) return null
  const text = clip(raw.text, 120)
  if (!text) return null
  return {
    id: String(raw.id ?? '').slice(0, 24) || `p-${hashId(text)}`,
    kind: String(raw.kind ?? 'share').slice(0, 20),
    need: PURPOSE_NEEDS.includes(raw.need) ? raw.need : '',
    action: String(raw.action ?? '').slice(0, 20),
    emotion: String(raw.emotion ?? '').slice(0, 20),
    text,
    source: String(raw.source ?? '').slice(0, 20),
    at: Number(raw.at) || 0,
    evidence: clip(raw.evidence, 120),
    createdAt: Number(raw.createdAt) || Date.now(),
    expiresAt: Number(raw.expiresAt) || 0,
    hits: clampInt(raw.hits, 0, 0, 99),
  }
}

export function normalizePurposeState(raw, now = Date.now()) {
  const base = createPurposeState(now)
  if (!isPlainObject(raw)) return base
  base.day = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.day ?? '')) ? String(raw.day) : localDateKey(now)
  base.motives = normalizeMotives(raw.motives, now)
  base.waitForInboundAt = Math.max(0, Math.min(now, Number(raw.waitForInboundAt) || 0))
  base.lastDecision = clip(raw.lastDecision, 20)
  base.countToday = clampInt(raw.countToday, 0, 0, 99)
  base.lastRunAt = Number(raw.lastRunAt) || 0
  base.lastAttemptAt = Number(raw.lastAttemptAt) || 0
  base.socialDay = ['open', 'rest'].includes(raw.socialDay) ? raw.socialDay : ''
  base.lastInboundAt = Number(raw.lastInboundAt) || 0
  base.lastSentAt = Number(raw.lastSentAt) || 0
  base.lastOutcome = String(raw.lastOutcome ?? '').slice(0, 24)
  base.lastPurpose = clip(raw.lastPurpose, 120)
  base.lastText = clip(raw.lastText, 200)
  base.nextFireAt = Number(raw.nextFireAt) || 0
  base.attempts = clampInt(raw.attempts, 0, 0, 20)
  base.drives = normalizeDrives(raw.drives)
  base.drivesAt = Number(raw.drivesAt) || 0
  base.replyHours = normalizeReplyHours(raw.replyHours)
  base.replyWeekday = normalizeCounts(raw.replyWeekday, 7)
  base.replyHoursSeen = (Array.isArray(raw.replyHoursSeen) ? raw.replyHoursSeen : [])
    .map(String)
    .slice(-200)
  base.needFeedback = normalizeNeedFeedback(raw.needFeedback)
  base.lastEmotion = String(raw.lastEmotion ?? '').slice(0, 20)
  base.lastEmotionText = clip(raw.lastEmotionText, 30)
  base.moods = normalizeMoods(raw.moods)
  base.moodsAt = Number(raw.moodsAt) || 0

  base.moodsMigratedAt = Number(raw.moodsMigratedAt) || 0
  base.lastGoalId = String(raw.lastGoalId ?? '').slice(0, 24)
  base.lastMaterialCount = clampInt(raw.lastMaterialCount, 0, 0, 999)
  base.lastCandidateCount = clampInt(raw.lastCandidateCount, 0, 0, 99)
  base.goals = normalizeGoals(raw.goals, now)
  base.observations = updateObservations(raw.observations, [], now)
  base.history = (Array.isArray(raw.history) ? raw.history : [])
    .map(normalizeHistoryEntry)
    .filter(Boolean)
    .slice(-200)
  // 待续备忘和本轮历史用同一时间写入，模型改写过的追问也能按来源排除。
  const retired = new Set(base.history.filter(h => legacyRelationshipGoal(h.planned)).map(h => h.at))
  base.pending = (Array.isArray(raw.pending) ? raw.pending : [])
    .map(normalizePendingEntry)
    .filter(p => p && !(p.source === 'memo' && p.need === 'identity' &&
      (retired.has(p.createdAt) || legacyRelationshipGoal(p.text))))
    .slice(-20)
  base.lastSkip = isPlainObject(raw.lastSkip)
    ? { at: Number(raw.lastSkip.at) || 0, reason: String(raw.lastSkip.reason ?? '').slice(0, 80) }
    : null
  return base
}

function normalizeNeedFeedback(raw) {
  const out: Record<string, any> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const need of PURPOSE_NEEDS) {
    const s = raw[need]
    if (!s || typeof s !== 'object') continue
    const entry = {
      positive: clampInt(s.positive, 0, 0, 9999),
      negative: clampInt(s.negative, 0, 0, 9999),
      neutral: clampInt(s.neutral, 0, 0, 9999),
    }
    if (entry.positive || entry.negative || entry.neutral) out[need] = entry
  }
  return out
}
