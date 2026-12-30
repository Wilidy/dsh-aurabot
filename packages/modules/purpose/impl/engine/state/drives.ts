import { personaInterests } from '../../../../../../src/persona/interests.ts'
import {
  HOUR,
  isPlainObject,
  clampInt,
  clip,
  type DeriveDrivesOptions,
  type AppraiseMaterialOptions,
  type SatisfyDrivesOptions,
  type NormalizeMoodsOptions,
  type DeriveMoodsOptions,
} from './types.ts'
import { clamp01 } from '../goal/goals.ts'
import {
  PURPOSE_NEEDS,
  NEED_LABELS,
  EMOTION_LABELS,
  DEFAULT_DRIVES,
  NEED_WORDS,
  PERSONA_WORDS,
  POSITIVE_RE,
  NEGATIVE_RE,
  AROUSAL_RE,
  RELATION_RE,
  SELF_REF_RE,
  findAffirmative,
} from './vocabulary.ts'

export {
  DESIRE_RE,
  PLAN_RE,
  QUESTION_RE,
  PROMISE_RE,
  PURPOSE_NEEDS,
  NEED_LABELS,
  ACTION_LABELS,
  EMOTION_LABELS,
  EMOTION_PROFILES,
  emotionProfile,
  emotionLabelFor,
  DEFAULT_DRIVES,
  POSITIVE_RE,
  NEGATIVE_RE,
  RELATION_RE,
  isNegated,
  findAffirmative,
  GOAL_OWNERS,
  GOAL_OWNER_LABELS,
  GOAL_STATUSES,
} from './vocabulary.ts'

export function normalizeDrives(input) {
  const out = { ...DEFAULT_DRIVES }
  if (!input || typeof input !== 'object') return out
  for (const need of PURPOSE_NEEDS) {
    const n = Number(input[need])
    if (Number.isFinite(n)) out[need] = Math.min(1, Math.max(0, n))
  }
  return out
}

export function needAffinity(text, roleName = '', roleAliases = []) {
  const t = String(text ?? '').toLowerCase()
  const out: Record<string, any> = {}
  let any = 0
  for (const need of PURPOSE_NEEDS) {
    let hits = 0
    for (const word of NEED_WORDS[need]) if (findAffirmative(t, word)) hits += 1
    if (
      need === 'identity' &&
      [roleName, ...roleAliases].some((name) => name && t.includes(String(name).toLowerCase()))
    )
      hits += 1
    const value = Math.min(1, hits / 2.5)
    out[need] = value
    if (value > 0) any += 1
  }
  if (!any) out.share = 0.3
  if (out.install > 0 && out.identity > 0) out.identity = Math.min(1, out.identity + 0.2)
  if (out.play > 0 && out.connect > 0) out.play = Math.min(1, out.play + 0.15)
  return out
}

const PERSONA_OVERRIDES = Object.freeze([
  { key: 'riskScale', value: 1.25, words: ['胆小', '谨慎', '怕麻烦', '稳重点', '别乱花钱'] },
  { key: 'riskScale', value: 0.8, words: ['大胆', '敢试', '爱折腾', '勇于尝试'] },
  { key: 'dailyMaxBonus', value: 1, words: ['话痨', '话多', '爱分享', '多聊聊', '嘴碎'] },
  { key: 'dailyMaxBonus', value: -1, words: ['高冷', '少打扰', '别烦我', '安静点'] },
  { key: 'connectFloor', value: 0.1, words: ['黏人', '粘人', '怕孤独', '缺爱'] },
])

export function analyzePersona(text) {
  const raw = String(text ?? '')
  const t = raw.toLowerCase()
  const bias: Record<string, any> = {}
  const traits = []
  for (const need of PURPOSE_NEEDS) {
    let hits = 0
    for (const word of PERSONA_WORDS[need]) if (t.includes(String(word).toLowerCase())) hits += 1
    const value = Math.min(0.28, hits * 0.07)
    bias[need] = value
    if (hits > 0) traits.push({ need, label: NEED_LABELS[need], hits, bias: value })
  }
  traits.sort((a, b) => b.hits - a.hits || b.bias - a.bias)
  const overrides: Record<string, any> = {}
  const bestIdx: Record<string, any> = {}
  for (const rule of PERSONA_OVERRIDES) {
    for (const word of rule.words) {
      const idx = t.indexOf(word)
      if (idx < 0) continue
      if (bestIdx[rule.key] == null || idx < bestIdx[rule.key]) {
        bestIdx[rule.key] = idx
        overrides[rule.key] = rule.value
      }
    }
  }
  return {
    bias,
    interests: personaInterests(t).slice(0, 8),
    traits,
    overrides,
    text: clip(raw.replace(/\s+/g, ' ').trim(), 300),
    hasText: Boolean(raw.trim()),
  }
}

export function applyPersonaOverrides(config, persona = null) {
  const ov = persona?.overrides
  if (!ov || typeof ov !== 'object') return config
  const out = { ...config }
  if (Number.isFinite(ov.riskScale)) {
    out.riskScale = Math.min(2, Math.max(0.3, (Number(config.riskScale) || 1) * ov.riskScale))
  }
  if (Number.isFinite(ov.dailyMaxBonus) && (Number(out.dailyMax) || 0) > 0) {
    out.dailyMax = clampInt(out.dailyMax + ov.dailyMaxBonus, out.dailyMax, 0, 24)
  }
  out.connectFloor = Number.isFinite(ov.connectFloor)
    ? Math.min(0.3, Math.max(0, ov.connectFloor))
    : 0
  return out
}
export function cleanTopic(text, max = 24) {
  const s = String(text ?? '')
    .replace(/^[《「【\[\s]+|[》」】\]\s]+$/g, '')
    .replace(/[，。！？；、,.!?;:~～]+$/g, '')
    .replace(/[吗呢啊吧呀哦嘛啦]+$/g, '')
    .replace(/(怎么玩|怎么样|是什么|好不好|在哪|多少钱|干什么|是什么样)$/g, '')
    .replace(/[，。！？；、,.!?;:~～]+$/g, '')
    .trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export function extractTopic(text, title = '') {
  if (title) return cleanTopic(title)
  const raw = String(text ?? '')
  const quoted = /《([^》]{2,30})》|「([^」]{2,30})」|【([^】]{2,30})】/.exec(raw)
  if (quoted) return cleanTopic(quoted[1] || quoted[2] || quoted[3])
  const afterDemonstrative =
    /(?:那个|这个|一个|这款|那款|一部|一款)([^\s，。！？；、,.!?;]{2,18})/.exec(raw)
  if (afterDemonstrative) return cleanTopic(afterDemonstrative[1])
  const plugin = /([\u4e00-\u9fffA-Za-z0-9_-]{2,16}插件)/.exec(raw)
  if (plugin) return cleanTopic(plugin[1])
  return cleanTopic(clip(raw, 18))
}

function isSelfReference(text, roleName = '', roleAliases = []) {
  const raw = String(text ?? '').toLowerCase()
  if ([roleName, ...roleAliases].some((name) => name && raw.includes(String(name).toLowerCase())))
    return true
  return SELF_REF_RE.test(raw)
}

export function emotionCues(text) {
  const raw = String(text ?? '')
  return {
    positive: POSITIVE_RE.test(raw),
    negative: NEGATIVE_RE.test(raw),
    arousal: AROUSAL_RE.test(raw) ? 0.85 : 0.4,
  }
}

export function enrichMaterial(item, roleName = '', roleAliases = []) {
  const text = `${item?.title ?? ''} ${item?.text ?? ''} ${item?.quote ?? ''}`
  return {
    ...item,
    selfRef: isSelfReference(text, roleName, roleAliases),
    needAffinity: needAffinity(text, roleName, roleAliases),
    topic: item?.topic || extractTopic(text, item?.title),
    cues: emotionCues(text),
  }
}

// 没有聊天时间表示未知，不能凭空累计一天的孤独感。
export function hoursSinceContact(now: number, lastMasterAt: number) {
  return lastMasterAt > 0 ? Math.max(0, (now - lastMasterAt) / HOUR) : 0
}

export function deriveDrives({
  drives,
  drivesAt = 0,
  materials = [],
  now = Date.now(),
  lastMasterAt = 0,
  personaBias = null,
  needFeedback = null,
  halfLifeHours = 8,
  connectFloor = 0,
}: DeriveDrivesOptions = {}) {
  const next: Record<string, number> = normalizeDrives(drives)
  const hours = drivesAt > 0 ? Math.min(72, Math.max(0, (now - drivesAt) / HOUR)) : 0
  const decay = Math.pow(0.5, hours / Math.max(1, Number(halfLifeHours) || 8))
  for (const need of PURPOSE_NEEDS) {
    next[need] = DEFAULT_DRIVES[need] + (next[need] - DEFAULT_DRIVES[need]) * decay
  }

  if (needFeedback && typeof needFeedback === 'object') {
    for (const need of PURPOSE_NEEDS) {
      const s = needFeedback[need]
      const pos = Number(s?.positive) || 0
      const neg = Number(s?.negative) || 0
      if (pos + neg < 5) continue
      if (pos / (pos + neg) >= 0.6) {
        next[need] = Math.min(1, Math.max(next[need], DEFAULT_DRIVES[need] + 0.08))
      } else if (pos / (pos + neg) <= 0.3) {
        next[need] = DEFAULT_DRIVES[need] + (next[need] - DEFAULT_DRIVES[need]) * 0.85
      }
    }
  }

  if (personaBias && typeof personaBias === 'object') {
    for (const need of PURPOSE_NEEDS) {
      const bias = Number(personaBias[need])
      if (Number.isFinite(bias) && bias > 0) {
        next[need] = Math.min(1, Math.max(next[need], DEFAULT_DRIVES[need] + Math.min(0.3, bias)))
      }
    }
  }
  const hoursSinceMaster = hoursSinceContact(now, lastMasterAt)

  next.connect = Math.min(0.95, next.connect + Math.min(0.5, (hoursSinceMaster / 24) * 0.4))

  const cFloor = Math.min(0.3, Math.max(0, Number(connectFloor) || 0))
  if (cFloor > 0)
    next.connect = Math.min(0.95, Math.max(next.connect, DEFAULT_DRIVES.connect + cFloor))

  for (const material of materials.slice(0, 24)) {
    const affinity =
      material.needAffinity ?? needAffinity(`${material.title ?? ''} ${material.text ?? ''}`)
    for (const need of PURPOSE_NEEDS) {
      next[need] = Math.min(1, next[need] + affinity[need] * 0.045)
    }
  }
  return { drives: next, drivesAt: now }
}

export function topNeedOf(affinity, drives = DEFAULT_DRIVES) {
  let best = 'share'
  let bestScore = -1
  for (const need of PURPOSE_NEEDS) {
    const score = (Number(affinity?.[need]) || 0) * (0.35 + (Number(drives?.[need]) || 0))
    if (score > bestScore) {
      best = need
      bestScore = score
    }
  }
  return best
}

export function appraiseMaterial({
  material,
  need,
  now = Date.now(),
  lastMasterAt = 0,
}: AppraiseMaterialOptions = {}) {
  const text = `${material?.title ?? ''} ${material?.text ?? ''}`
  const cues = material?.cues ?? emotionCues(text)
  const self = Boolean(material?.selfRef)
  const hoursSinceMaster = hoursSinceContact(now, lastMasterAt)
  if (self && RELATION_RE.test(text) && hoursSinceMaster >= 6) return 'lonely'
  if (/羡慕|嫉妒|别人|他们|都在/.test(text) && !self) return 'envious'
  if (need === 'care' && cues.negative) return 'worried'
  if (need === 'identity' && self && cues.positive) return 'proud'
  if (need === 'learn' || need === 'install' || need === 'identity') return 'curious'
  if ((need === 'play' || need === 'consume') && (cues.positive || cues.arousal > 0.6))
    return 'excited'
  if (need === 'connect' && cues.positive) return 'affectionate'
  if (need === 'share' && (cues.positive || cues.arousal > 0.6)) return 'amused'
  if (!cues.positive && !cues.negative && hoursSinceMaster >= 8) return 'bored'
  return 'content'
}

export function satisfyDrives(
  drives,
  { need = '', action = '', outcome = 'sent' }: SatisfyDrivesOptions = {},
) {
  const next: Record<string, number> = normalizeDrives(drives)
  if (outcome === 'sent') {
    if (need && next[need] != null) next[need] *= 0.45
    if (action === 'confide' || need === 'connect') next.connect *= 0.55
    next.share *= 0.9
  } else if (outcome === 'silent') {
    if (need && next[need] != null) next[need] *= 0.85
  }
  return next
}

export function normalizeMoods(raw: NormalizeMoodsOptions = {}) {
  const next: Record<string, any> = {}
  if (isPlainObject(raw)) {
    for (const emotion of Object.keys(EMOTION_LABELS)) {
      const v = Number(raw[emotion])
      if (Number.isFinite(v)) next[emotion] = clamp01(v)
    }
  }
  return next
}

export function deriveMoods({
  moods = {},
  moodsAt = 0,
  lastEmotion = '',
  now = Date.now(),
  halfLifeHours = 6,
}: DeriveMoodsOptions = {}) {
  const next = normalizeMoods(moods)
  const hours = moodsAt > 0 ? Math.min(72, Math.max(0, (now - moodsAt) / HOUR)) : 0
  const decay = Math.pow(0.5, hours / Math.max(1, Number(halfLifeHours) || 6))
  for (const emotion of Object.keys(next)) next[emotion] *= decay
  if (EMOTION_LABELS[lastEmotion]) {
    next[lastEmotion] = Math.min(1, (next[lastEmotion] || 0) + 0.45)
  }
  return { moods: next, moodsAt: now }
}
