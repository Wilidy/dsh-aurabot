import {
  DEFAULT_EMOTIONS,
  emotionLabels,
  emotionProfiles,
  profileOf,
  resolveEmotion,
} from '../../../../../../src/persona/emotions.ts'

export type NormalizePurposeConfigOptions = Partial<Record<'ownerQQ', any>>
export type EnsurePurposeScheduleOptions = Partial<Record<'now' | 'config' | 'random', any>>
export type BestReplyHourShiftOptions = Partial<Record<'maxShiftMs', any>>
export type BestReplyWeekdayShiftOptions = Partial<Record<'minSamples', any>>
export type PlanNextFireOptions = Partial<
  Record<
    'now' | 'config' | 'lastRunAt' | 'countToday' | 'replyHours' | 'replyWeekday' | 'random',
    any
  >
>
export type EvaluatePurposeTickOptions = Partial<
  Record<'now' | 'config' | 'state' | 'env' | 'random', any>
>
export type MarkPurposeDeliveredOptions = Partial<Record<'now' | 'planned', any>>
export type MarkPurposeSkipOptions = Partial<Record<'now' | 'reason' | 'nextFireAt', any>>
export type ApplyPurposeOutcomeOptions = Partial<
  Record<'now' | 'config' | 'outcome' | 'text' | 'memo' | 'planned' | 'random', any>
>
export type PrunePurposeStateOptions = Partial<Record<'now' | 'config', any>>
export type CollectMaterialsOptions = Partial<
  Record<
    | 'now'
    | 'config'
    | 'ownerUin'
    | 'ownerKey'
    | 'roleName'
    | 'roleAliases'
    | 'conversations'
    | 'feedEntries'
    | 'memoryRecords'
    | 'followUpRecords',
    any
  >
>
export type DeriveDrivesOptions = Partial<
  Record<
    | 'drives'
    | 'drivesAt'
    | 'materials'
    | 'now'
    | 'lastMasterAt'
    | 'personaBias'
    | 'needFeedback'
    | 'halfLifeHours'
    | 'connectFloor',
    any
  >
>
export type AppraiseMaterialOptions = Partial<
  Record<'material' | 'need' | 'now' | 'lastMasterAt', any>
>
export type SatisfyDrivesOptions = Partial<Record<'need' | 'action' | 'outcome', any>>
export type NormalizeMoodsOptions = Partial<
  Record<
    | 'at'
    | 'outcome'
    | 'kind'
    | 'need'
    | 'action'
    | 'emotion'
    | 'purpose'
    | 'text'
    | 'planned'
    | 'sourceId'
    | 'goalId'
    | 'goalOwner'
    | 'confidence'
    | 'id'
    | 'source'
    | 'createdAt'
    | 'expiresAt'
    | 'hits'
    | 'day'
    | 'countToday'
    | 'lastRunAt'
    | 'lastAttemptAt'
    | 'lastSentAt'
    | 'lastOutcome'
    | 'lastPurpose'
    | 'lastText'
    | 'nextFireAt'
    | 'attempts'
    | 'drives'
    | 'drivesAt'
    | 'replyHours'
    | 'replyWeekday'
    | 'replyHoursSeen'
    | 'needFeedback'
    | 'lastEmotion'
    | 'lastEmotionText'
    | 'moods'
    | 'moodsAt'
    | 'moodsMigratedAt'
    | 'lastGoalId'
    | 'lastMaterialCount'
    | 'lastCandidateCount'
    | 'goals'
    | 'observations'
    | 'pending'
    | 'history'
    | 'lastSkip'
    | 'toLowerCase'
    | 'replace'
    | 'trim'
    | 'includes'
    | 'key'
    | 'domain'
    | 'object'
    | 'count'
    | 'firstAt'
    | 'lastAt'
    | 'subjects'
    | 'positive'
    | 'negative'
    | 'seenIds'
    | 'intent'
    | 'owner'
    | 'evidence'
    | 'value'
    | 'urgency'
    | 'risk'
    | 'nextStep'
    | 'status'
    | 'lastSeenAt'
    | 'lastActionAt'
    | 'lastFeedbackAt'
    | 'sightings',
    any
  >
>
export type DeriveMoodsOptions = Partial<
  Record<'moods' | 'moodsAt' | 'lastEmotion' | 'now' | 'halfLifeHours', any>
>
export type AnalyzeEventOptions = Partial<Record<'drives' | 'persistence' | 'roleName', any>>
export type MakeGoalOptions = Partial<
  Record<
    | 'owner'
    | 'domain'
    | 'object'
    | 'intent'
    | 'action'
    | 'evidence'
    | 'confidence'
    | 'value'
    | 'urgency'
    | 'risk'
    | 'emotion'
    | 'now'
    | 'ttlDays'
    | 'source'
    | 'status',
    any
  >
>
export type HypothesesForEventOptions = Partial<
  Record<'drives' | 'now' | 'lastMasterAt' | 'hoursSinceMaster' | 'riskScale', any>
>
export type MergeGoalOptions = Partial<Record<'fresh', any>>
export type PersonaGoalSpecOptions = Partial<
  Record<'now' | 'lastMasterAt' | 'hoursSinceMaster', any>
>
export type FormGoalHypothesesOptions = Partial<
  Record<
    | 'materials'
    | 'goals'
    | 'observations'
    | 'drives'
    | 'now'
    | 'lastMasterAt'
    | 'config'
    | 'roleName'
    | 'persona',
    any
  >
>
export type ActionForNeedOptions = Partial<Record<'emotion' | 'hoursSinceMaster', any>>
export type IntentForNeedOptions = Partial<Record<'emotion' | 'hoursSinceMaster', any>>
export type MinePurposeSeedsOptions = Partial<
  Record<'materials' | 'now' | 'roleName' | 'config' | 'drives' | 'history' | 'lastMasterAt', any>
>
export type AddOptions = Partial<Record<'need' | 'emotion' | 'action' | 'topic', any>>
export type SelectPurposeOptions = Partial<
  Record<
    | 'seeds'
    | 'weigh'
    | 'goals'
    | 'pending'
    | 'history'
    | 'config'
    | 'drives'
    | 'now'
    | 'lastMasterAt'
    | 'random'
    | 'emotions',
    any
  >
>
export type BuildPurposePromptOptions = Partial<
  Record<
    | 'now'
    | 'config'
    | 'mode'
    | 'ownerUin'
    | 'ownerName'
    | 'token'
    | 'contextBlocks'
    | 'conversationProvided'
    | 'materials'
    | 'candidates'
    | 'selected'
    | 'pending'
    | 'history'
    | 'stats'
    | 'drives'
    | 'emotions',
    any
  >
>
export type ParseFeelingsOptions = Partial<Record<'need', any>>
export type AddPendingPurposeOptions = Partial<
  Record<
    'at' | 'evidence' | 'text' | 'kind' | 'need' | 'action' | 'emotion' | 'now' | 'config',
    any
  >
>
export type SummarizePurposeStateOptions = Partial<Record<'config' | 'now' | 'emotions', any>>

export const PURPOSE_STATE_VERSION = 1
export const FOLLOW_UP_WEIGHT = 4

export interface PurposeConfigShape {
  enabled: boolean
  ownerUin: string
  gapMinMs: number
  gapMaxMs: number
  initialDelayMinMs: number
  dailyMax: number
  quietStart: string
  quietEnd: string
  idleThresholdMs: number
  materialWindowHours: number
  feedWindowDays: number
  maxMaterials: number
  minMaterials: number
  retryMs: number
  maxAttempts: number
  historyLimit: number
  pendingTtlDays: number
  maxCandidates: number
  promptMaxChars: number
  pendingShareProbability: number
  lonelyEmotionWeight: number
  enviousEmotionWeight: number
  needRepeatPenalty: number
  needRepeatPenalty2: number
  driveHalfLifeHours: number
  riskScale: number
}

export const DEFAULT_PURPOSE_CONFIG: Readonly<PurposeConfigShape> = Object.freeze({
  enabled: true,
  ownerUin: '',
  gapMinMs: 150 * 60 * 1000,
  gapMaxMs: 300 * 60 * 1000,
  initialDelayMinMs: 30 * 60 * 1000,
  dailyMax: 4,
  quietStart: '23:30',
  quietEnd: '08:30',
  idleThresholdMs: 30 * 60 * 1000,
  materialWindowHours: 72,
  feedWindowDays: 7,
  maxMaterials: 36,
  minMaterials: 2,
  retryMs: 15 * 60 * 1000,
  maxAttempts: 3,
  historyLimit: 60,
  pendingTtlDays: 14,
  maxCandidates: 6,
  promptMaxChars: 16000,
  pendingShareProbability: 0.5,
  lonelyEmotionWeight: 1.2,
  enviousEmotionWeight: 1.1,
  needRepeatPenalty: 0.72,
  needRepeatPenalty2: 0.65,
  driveHalfLifeHours: 8,
  riskScale: 1,
})

export const MINUTE = 60 * 1000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export function isPlainObject(value): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

export function clip(text, max = 120) {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export function redactNumbers(text) {
  return String(text ?? '').replace(/\b\d{6,12}\b/g, '[号码]')
}
