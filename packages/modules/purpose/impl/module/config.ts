import { isOn } from '../../../../../src/core/config/state/switch.ts'
import { ownerId as configOwner } from '../../../../../src/core/config/owners.ts'
import { quietWindowOf } from '../../../../../src/core/support/time/time-window.ts'
import { cleanOutboundText } from '../../../../../src/chat/reply/index.ts'
import { splitReplyMessages } from '../../../../../src/chat/reply/format/messages.ts'
import { selfNames } from '../../../../../src/persona/personas.ts'
import { normalizeSelection } from '../../../../../src/core/config/chat-model.ts'
import {
  DEFAULT_PURPOSE_CONFIG,
  PURPOSE_NEEDS,
  NEED_LABELS,
  normalizePurposeConfig,
  createPurposeState,
  normalizePurposeState,
  ensurePurposeDay,
  ensurePurposeSchedule,
  planNextFire,
  evaluatePurposeTick,
  markPurposeDelivered,
  markPurposeSkip,
  applyPurposeOutcome,
  collectMaterials,
  analyzePersona,
  deriveDrives,
  formGoalHypotheses,
  applyPersonaOverrides,
  inQuietHours,
  minePurposeSeeds,
  selectPurpose,
  buildPurposePrompt,
  parsePurposeMemo,
  emotionProfile,
  summarizePurposeState,
  recordOwnerReplyHours,
  formatMaterialLine,
} from '../engine/index.ts'

type PurposeConfigOptions = Partial<
  Record<'speakUp' | 'ext' | 'enabled' | 'owners' | 'ownerName', any>
>

export const MINUTE = 60_000
export const MOOD_PREFIX = '【系统提醒，不是主人说的话】（她主动找你）'
export const SILENCE = '/'

export const clip = (text, max = 120) => {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}
export const clampInt = (v, d, lo, hi) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d
}

export function purposeConfig(cfg: PurposeConfigOptions = {}) {
  const su = cfg.speakUp || {}
  const ext = (cfg.ext && cfg.ext.purpose) || {}
  const awakeFrom = clampInt(ext.awakeFrom ?? su.awakeFrom, 8, 0, 24)
  const awakeTo = clampInt(ext.awakeTo ?? su.awakeTo, 23, 0, 24)

  const quiet = quietWindowOf(awakeFrom, awakeTo)

  return {
    ...normalizePurposeConfig({
      enabled: isOn(cfg) && isOn(ext),
      ownerUin: configOwner(cfg),
      gapMinMs: clampInt(ext.minIntervalMinutes ?? su.minIntervalMinutes, 90, 5, 2880) * MINUTE,
      gapMaxMs: clampInt(ext.maxIntervalMinutes ?? su.maxIntervalMinutes, 240, 5, 2880) * MINUTE,
      initialDelayMinMs: clampInt(ext.initialDelayMinutes, 15, 1, 720) * MINUTE,
      dailyMax: clampInt(ext.maxPerDay ?? su.maxPerDay, 3, 0, 20),
      idleThresholdMs: clampInt(ext.idleMinutes ?? su.idleMinutes, 40, 0, 1440) * MINUTE,
      minMaterials: clampInt(ext.minMaterials, DEFAULT_PURPOSE_CONFIG.minMaterials, 0, 20),
      maxMaterials: clampInt(ext.maxMaterials, DEFAULT_PURPOSE_CONFIG.maxMaterials, 6, 80),
      maxCandidates: clampInt(ext.maxCandidates, DEFAULT_PURPOSE_CONFIG.maxCandidates, 3, 10),
      promptMaxChars: clampInt(
        ext.promptMaxChars,
        DEFAULT_PURPOSE_CONFIG.promptMaxChars,
        4000,
        30000,
      ),
      ...quiet,
    }),

    scoringModel: normalizeSelection(ext.scoringModel),

    nudge: ext.nudge ?? su.nudge ?? true,
  }
}

export function cleanReply(raw, options, cfg?) {
  let s = String(raw ?? '')
  const cut =
    /(^|\n)\s*(?:[【\[]\s*(?:目的|需求|情绪|感受|类型|状态|待续)\s*[】\]]|[【\[]?\s*内部备忘)/.exec(s)
  if (cut) s = s.slice(0, cut.index)
  s = s.replace(/^[「“"'']+/, '').replace(/[」”"'']+$/, '')
  for (const name of selfNames(cfg)) {
    if (s.slice(0, name.length).toLowerCase() !== name.toLowerCase()) continue
    const tail = s.slice(name.length)
    if (/^\s*[:：]/.test(tail)) {
      s = tail.replace(/^\s*[:：]\s*/, '')
      break
    }
  }
  s = cleanOutboundText(s, options).trim()
  if (!s || s.trim() === SILENCE || s.replace(/\s/g, '').startsWith('[沉默]')) return ''
  return s
}

export function cleanPurposeMessages(raw, options, cfg?) {
  return splitReplyMessages(String(raw ?? ''), true)
    .map(({ body }) => cleanReply(body, options, cfg))
    .filter(Boolean)
    .map((body) => `<message>${body}</message>`)
    .join('')
}
