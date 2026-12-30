import { finishMotive } from '../state/motivation.ts'
import {
  clockText,
  parseClock,
  inQuietHours,
  quietEndAfter,
  nextDayStartAfter,
  normalizeCounts,
  normalizeReplyHours,
  bestReplyHourShift,
} from '../../../../../../src/core/support/time/clock.ts'
import {
  DEFAULT_PURPOSE_CONFIG,
  MINUTE,
  HOUR,
  DAY,
  clip,
  type EnsurePurposeScheduleOptions,
  type BestReplyWeekdayShiftOptions,
  type PlanNextFireOptions,
  type EvaluatePurposeTickOptions,
  type MarkPurposeDeliveredOptions,
  type MarkPurposeSkipOptions,
  type ApplyPurposeOutcomeOptions,
  type PrunePurposeStateOptions,
} from '../state/types.ts'
import { PURPOSE_NEEDS, satisfyDrives } from '../state/drives.ts'
import { applyFeelingDeltas, addPendingPurpose, resolvePendingPurpose } from '../reply/prompt.ts'
import { localDateKey } from './normalization.ts'

export {
  localDateKey,
  normalizePurposeConfig,
  createPurposeState,
  normalizePurposeState,
} from './normalization.ts'

export { clockText, parseClock, inQuietHours, quietEndAfter, nextDayStartAfter, bestReplyHourShift }

export function ensurePurposeDay(state, now = Date.now()) {
  const day = localDateKey(now)
  if (state.day !== day) {
    state.day = day
    state.countToday = 0
    state.socialDay = ''
  }
  return state
}

function spreadContactTime(start, config, random) {
  const end = new Date(start)
  const { hh, mm } = parseClock(config.quietStart)
  end.setHours(hh, mm, 0, 0)
  if (end.getTime() <= start) end.setDate(end.getDate() + 1)
  const available =
    config.quietStart === config.quietEnd ? 180 : Math.floor((end.getTime() - start) / MINUTE) - 1
  const max = Math.max(0, Math.min(180, available))
  const min = Math.min(15, max)
  return start + (min + Math.floor(random() * (max - min + 1))) * MINUTE
}

function tomorrowContactTime(now, config, random) {
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  const start = midnight.getTime()
  return spreadContactTime(
    inQuietHours(start, config) ? quietEndAfter(start, config) : start,
    config,
    random,
  )
}

export function ensurePurposeSchedule(
  state,
  {
    now = Date.now(),
    config = DEFAULT_PURPOSE_CONFIG,
    random = Math.random,
  }: EnsurePurposeScheduleOptions = {},
) {
  const skip = state.lastSkip
  if (
    skip &&
    ['quiet', 'daily-max'].includes(skip.reason) &&
    config.quietStart !== config.quietEnd &&
    state.nextFireAt === quietEndAfter(skip.at, config)
  ) {
    state.nextFireAt = spreadContactTime(state.nextFireAt, config, random)
  }
  if (!state.nextFireAt) {
    let at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, config.gapMinMs))

    const shift = bestReplyHourShift(at, state.replyHours)
    if (shift > 0) at += shift
    if (inQuietHours(at, config)) at = spreadContactTime(quietEndAfter(at, config), config, random)
    state.nextFireAt = at
  }
  return state
}

export function recordOwnerReplyHours(state, materials, now = Date.now()) {
  const hist = normalizeReplyHours(state.replyHours)
  const week = normalizeCounts(state.replyWeekday, 7)
  const seen = new Set(Array.isArray(state.replyHoursSeen) ? state.replyHoursSeen.map(String) : [])
  let changed = false
  for (const m of Array.isArray(materials) ? materials : []) {
    if (m?.kind !== 'owner') continue
    const at = Number(m.at) || 0
    if (!at || at > now) continue
    const id = String(m.id ?? '') || `t:${at}`
    if (seen.has(id)) continue
    seen.add(id)
    const d = new Date(at)
    hist[d.getHours()] += 1
    week[d.getDay()] += 1
    changed = true
  }
  if (changed) {
    state.replyHours = hist
    state.replyWeekday = week
    state.replyHoursSeen = [...seen].slice(-200)
  }
  return state
}

export function bestReplyWeekdayShift(
  at,
  replyWeekday = [],
  { minSamples = 7 }: BestReplyWeekdayShiftOptions = {},
) {
  const hist = normalizeCounts(replyWeekday, 7)
  const total = hist.reduce((s, v) => s + v, 0)
  if (total < minSamples) return 0
  const days = hist.filter((v) => v > 0).length
  if (days < 2) return 0
  const best = Math.max(...hist)
  if (best <= 0) return 0
  const cur = hist[new Date(at).getDay()]
  if (cur >= best * 0.5) return 0
  for (let add = 1; add <= 7; add += 1) {
    const t = new Date(at)
    t.setDate(t.getDate() + add)
    if (hist[t.getDay()] >= best * 0.8) return t.getTime() - at
  }
  return 0
}

export function planNextFire({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  lastRunAt = 0,
  countToday = 0,
  replyHours = [],
  replyWeekday = [],
  random = Math.random,
}: PlanNextFireOptions = {}) {
  const min = Math.max(5 * MINUTE, Number(config.gapMinMs) || DEFAULT_PURPOSE_CONFIG.gapMinMs)
  const max = Math.max(min, Number(config.gapMaxMs) || min)
  const gap = Math.round(min + random() * (max - min))
  let at
  if (config.dailyMax > 0 && countToday >= config.dailyMax) {
    at = tomorrowContactTime(now, config, random)
  } else if (lastRunAt > 0) {
    at = lastRunAt + gap

    if (at < now + 2 * MINUTE) at = now + 2 * MINUTE
  } else {
    at = now + Math.max(MINUTE, Math.min(config.initialDelayMinMs, min))
  }

  const shift = bestReplyHourShift(at, replyHours)
  if (shift > 0) at += shift

  const dayShift = bestReplyWeekdayShift(at, replyWeekday)
  if (dayShift > 0) at += dayShift
  if (inQuietHours(at, config)) at = spreadContactTime(quietEndAfter(at, config), config, random)
  return at
}

function waitUntil(at, reason) {
  return { action: 'wait', reason, nextFireAt: Math.max(0, Math.round(at)) }
}

export function evaluatePurposeTick({
  now = Date.now(),
  config = DEFAULT_PURPOSE_CONFIG,
  state,
  env = {},
  random = Math.random,
}: EvaluatePurposeTickOptions = {}) {
  ensurePurposeDay(state, now)
  if (!config.enabled || env.enabled === false) return waitUntil(0, 'disabled')
  if (env.modeOk === false) return waitUntil(now + 5 * MINUTE, 'mode')
  if (env.dshReady === false) return waitUntil(now + 5 * MINUTE, 'dsh')
  if (env.paused === true) return waitUntil(now + 10 * MINUTE, 'paused')
  if (env.ownerAllowed === false) return waitUntil(now + HOUR, 'owner-not-allowed')
  if (state.nextFireAt && now < state.nextFireAt) return waitUntil(state.nextFireAt, 'waiting')
  if (inQuietHours(now, config))
    return waitUntil(spreadContactTime(quietEndAfter(now, config), config, random), 'quiet')
  if (
    state.nextFireAt &&
    config.quietStart !== config.quietEnd &&
    inQuietHours(now - 15 * MINUTE, config)
  ) {
    const start = quietEndAfter(now - 15 * MINUTE, config)
    if (state.nextFireAt < start)
      return waitUntil(spreadContactTime(start, config, random), 'quiet')
  }
  if (config.dailyMax > 0 && state.countToday >= config.dailyMax)
    return waitUntil(tomorrowContactTime(now, config, random), 'daily-max')
  if (!state.socialDay) state.socialDay = (env.socialRandom ?? random)() < 0.25 ? 'rest' : 'open'
  if (env.busy === true) return waitUntil(now + 5 * MINUTE, 'busy')
  if (env.friendOk === false) return waitUntil(now + 6 * HOUR, 'not-friend')
  if (env.budgetBlocked === true) return waitUntil(now + 30 * MINUTE, 'budget')
  return { action: 'run', reason: 'due', nextFireAt: now }
}

export function markPurposeDelivered(
  state,
  { now = Date.now(), planned = null }: MarkPurposeDeliveredOptions = {},
) {
  ensurePurposeDay(state, now)
  state.countToday += 1
  state.lastAttemptAt = now
  state.attempts = (Number(state.attempts) || 0) + 1
  state.lastOutcome = 'pending'
  if (planned?.text) state.lastPurpose = clip(planned.text, 120)
  return state
}

export function markPurposeSkip(
  state,
  { now = Date.now(), reason = '', nextFireAt = 0 }: MarkPurposeSkipOptions = {},
) {
  state.lastSkip = { at: now, reason: String(reason ?? '').slice(0, 80) }
  if (nextFireAt > 0) state.nextFireAt = nextFireAt
  return state
}

export function applyPurposeOutcome(
  state,
  {
    now = Date.now(),
    config = DEFAULT_PURPOSE_CONFIG,
    outcome = 'sent',
    text = '',
    memo = null,
    planned = null,
    random = Math.random,
  }: ApplyPurposeOutcomeOptions = {},
) {
  ensurePurposeDay(state, now)
  state.lastRunAt = now
  state.lastOutcome = String(outcome ?? 'sent').slice(0, 24)
  state.lastPurpose = clip(memo?.purpose || planned?.text || state.lastPurpose || '', 120)
  state.lastText = clip(text || state.lastText || '', 200)
  const need = PURPOSE_NEEDS.includes(memo?.need)
    ? memo.need
    : PURPOSE_NEEDS.includes(planned?.need)
      ? planned.need
      : ''
  const action = memo?.action || planned?.action || ''
  const emotion = memo?.emotionText ? '' : planned?.emotion || ''
  state.lastEmotion = String(emotion || planned?.emotion || state.lastEmotion || '').slice(0, 24)
  state.lastEmotionText = clip(memo?.emotionText || state.lastEmotionText || '', 30)

  const goalId = String(planned?.goalId || '').slice(0, 24)
  const goal = goalId
    ? (Array.isArray(state.goals) ? state.goals : []).find((g) => g?.id === goalId)
    : null
  state.lastGoalId = goalId
  if (goal && (state.lastOutcome === 'sent' || state.lastOutcome === 'silent')) {
    goal.attempts = Math.min(20, (Number(goal.attempts) || 0) + 1)
    goal.lastActionAt = now
    if (state.lastOutcome === 'sent') {
      if (goal.status === 'hypothesis') goal.status = 'active'
      goal.confidence = Math.min(0.95, (Number(goal.confidence) || 0.3) + 0.03)
    } else {
      goal.confidence = Math.max(0.05, (Number(goal.confidence) || 0.3) - 0.03)
    }
  }

  state.drives = satisfyDrives(state.drives, { need, action, outcome: state.lastOutcome })
  state.drivesAt = now

  if (memo?.feelings?.drives) {
    state.drives = applyFeelingDeltas(state.drives, memo.feelings.drives)
    state.drivesAt = now
  }
  if (state.lastOutcome === 'sent') {
    state.lastSentAt = now
    state.attempts = 0

    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : memo.purpose || '',
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: emotion || planned?.emotion || '',
        at: planned?.at,
        evidence: planned?.evidence,
        now,
        config,
      })
    } else if (memo?.status === '完成') {
      resolvePendingPurpose(state, memo.purpose || '')
    } else if (planned?.fromPending && planned?.text) {
      resolvePendingPurpose(state, planned.text)
    }
  } else if (state.lastOutcome === 'silent') {
    state.attempts = 0
    if (memo?.status === '待续') {
      addPendingPurpose(state, {
        text: memo.followUp && memo.followUp !== '无' ? memo.followUp : memo.purpose || '',
        kind: memo.kind || 'curiosity',
        need: need || planned?.need || '',
        action: action || planned?.action || '',
        emotion: emotion || planned?.emotion || '',
        at: planned?.at,
        evidence: planned?.evidence,
        now,
        config,
      })
    }
  }

  finishMotive(state, planned, state.lastOutcome, memo, now, config)
  state.history.push({
    decision: state.lastDecision,
    at: now,
    outcome: state.lastOutcome,
    kind: clip(memo?.kind || planned?.kind || '', 20),
    need,
    action,
    emotion: emotion || planned?.emotion || '',
    purpose: state.lastPurpose,
    text: state.lastOutcome === 'sent' ? state.lastText : '',
    planned: clip(planned?.text || '', 120),
    sourceId: clip(planned?.sourceId || '', 80),
    goalId,
    goalOwner: goal?.owner || planned?.goalOwner || '',
    confidence: goal?.confidence ?? planned?.confidence ?? null,
  })

  const retry =
    state.lastOutcome !== 'sent' &&
    state.lastOutcome !== 'silent' &&
    Number(state.attempts) < Number(config.maxAttempts)
  state.nextFireAt = retry
    ? now + Math.max(MINUTE, Number(config.retryMs) || DEFAULT_PURPOSE_CONFIG.retryMs)
    : planNextFire({
        now,
        config,
        lastRunAt: now,
        countToday: state.countToday,
        replyHours: state.replyHours,
        replyWeekday: state.replyWeekday,
        random,
      })
  prunePurposeState(state, { now, config })
  return state
}

export function prunePurposeState(
  state,
  { now = Date.now(), config = DEFAULT_PURPOSE_CONFIG }: PrunePurposeStateOptions = {},
) {
  const ttlMs =
    Math.max(1, Number(config.pendingTtlDays) || DEFAULT_PURPOSE_CONFIG.pendingTtlDays) * DAY
  state.pending = (Array.isArray(state.pending) ? state.pending : [])
    .filter((p) => p && p.text && (!p.expiresAt || Number(p.expiresAt) > now))
    .map((p) => ({ ...p, expiresAt: Number(p.expiresAt) || now + ttlMs }))
    .slice(-20)
  const limit = Math.max(10, Number(config.historyLimit) || DEFAULT_PURPOSE_CONFIG.historyLimit)
  state.history = (Array.isArray(state.history) ? state.history : []).slice(-limit)
  return state
}
