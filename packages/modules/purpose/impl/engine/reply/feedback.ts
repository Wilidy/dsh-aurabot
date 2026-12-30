import {
  DEFAULT_PURPOSE_CONFIG,
  DAY,
  clip,
  type ParseFeelingsOptions,
  type AddPendingPurposeOptions,
} from '../state/types.ts'
import { normalizeDrives, PURPOSE_NEEDS } from '../state/drives.ts'
import { textSimilarity, hashId } from '../plan/materials.ts'

const FEELING_NEED_MAP = Object.freeze({
  玩: 'play',
  学: 'learn',
  装: 'install',
  陪: 'connect',
  关心: 'care',
  分享: 'share',
  自我: 'identity',
  创作: 'create',
  体验: 'consume',
  play: 'play',
  learn: 'learn',
  install: 'install',
  connect: 'connect',
  care: 'care',
  share: 'share',
  identity: 'identity',
  create: 'create',
  consume: 'consume',
})

export function parseFeelings(text, { need = '' }: ParseFeelingsOptions = {}) {
  const raw = String(text ?? '')
  if (!raw.trim()) return null
  const drives: Record<string, any> = {}
  let moodDelta = 0
  let any = false

  const multi =
    /(?<word>关心|分享|自我|创作|体验|play|learn|install|connect|care|share|identity|create|consume)\s*(?<sign>[+-])\s*(?<value>\d+(?:\.\d+)?)/g
  const single = /(?<word>[喜欲意玩学装陪])\s*(?<sign>[+-])\s*(?<value>\d+(?:\.\d+)?)/g
  const tokens = []
  for (const m of String(raw ?? '')
    .toLowerCase()
    .matchAll(multi))
    tokens.push(m)
  for (const m of String(raw ?? '')
    .toLowerCase()
    .matchAll(single)) {
    const overlap = tokens.some((t) => m.index >= t.index && m.index < t.index + t[0].length)
    if (!overlap) tokens.push(m)
  }
  tokens.sort((a, b) => a.index - b.index)
  for (const m of tokens) {
    const key = m.groups.word
    const sign = m.groups.sign === '-' ? -1 : 1
    const value = Math.min(0.5, Math.max(0, Number(m.groups.value) || 0)) * sign
    if (!Number.isFinite(value) || value === 0) continue
    any = true
    if (key === '喜') {
      moodDelta += Math.max(-10, Math.min(10, value * 10))
    } else {
      const target =
        FEELING_NEED_MAP[key] === 'identity' && key !== '自我' && key !== 'identity'
          ? FEELING_NEED_MAP[key]
          : FEELING_NEED_MAP[key] ||
            (['欲', '意'].includes(key) && PURPOSE_NEEDS.includes(need) ? need : '')
      if (!target) continue
      drives[target] = Math.max(-0.5, Math.min(0.5, (drives[target] || 0) + value))
    }
  }
  if (!any) return null
  return { drives, moodDelta: Math.round(moodDelta * 100) / 100 }
}

export function applyFeelingDeltas(drives, deltas = {}) {
  const next: Record<string, number> = normalizeDrives(drives)
  for (const need of PURPOSE_NEEDS) {
    const d = Number(deltas?.[need])
    if (Number.isFinite(d)) next[need] = Math.min(1, Math.max(0, next[need] + d))
  }
  return next
}

export function parsePurposeMemo(text) {
  const raw = String(text ?? '')
  if (!raw.trim()) return null
  const grab = (label) => {
    const re = new RegExp(`[【\\[]${label}[】\\]]\\s*[:：]?\\s*([^\\n【\\[]{0,160})`)
    const m = re.exec(raw)
    return m ? m[1].trim() : ''
  }
  const purpose = grab('目的')
  const kindRaw = grab('类型')
  const statusRaw = grab('状态')
  const followUp = grab('待续')
  const needRaw = grab('需求')
  const emotionRaw = grab('情绪')
  const feelingsRaw = grab('感受')
  const kindMap = { 分享: 'share', 索取: 'ask', 关心: 'care', 好奇: 'curiosity', 追问: 'follow-up' }
  const needMap = {
    玩: 'play',
    学: 'learn',
    装: 'install',
    陪: 'connect',
    关心: 'care',
    分享: 'share',
    自我: 'identity',
    身份: 'identity',
    创作: 'create',
    体验: 'consume',
    play: 'play',
    learn: 'learn',
    install: 'install',
    connect: 'connect',
    care: 'care',
    share: 'share',
    identity: 'identity',
    create: 'create',
    consume: 'consume',
  }
  const actionMap = {
    share: 'share',
    ask: 'ask',
    care: 'ask',
    curiosity: 'curiosity',
    'follow-up': 'follow',
  }
  const status = /跳过/.test(statusRaw)
    ? '跳过'
    : /待续/.test(statusRaw)
      ? '待续'
      : /完成/.test(statusRaw)
        ? '完成'
        : ''
  let purposeText = purpose
  let kindText = kindRaw
  let statusText = statusRaw
  let followUpText = followUp
  let needText = needRaw
  let emotionTextRaw = emotionRaw
  if (!purposeText && !kindText && !statusText) {
    const loosePurpose = /^\s*目的\s*[:：]\s*([^\n【\[]{2,120})/m.exec(raw)
    const looseStatus = /^\s*状态\s*[:：]\s*([^\n【\[]{0,20})/m.exec(raw)
    const looseFollowUp = /^\s*待续\s*[:：]\s*([^\n【\[]{0,120})/m.exec(raw)
    if (loosePurpose) purposeText = loosePurpose[1].trim()
    if (looseStatus) statusText = looseStatus[1].trim()
    if (looseFollowUp) followUpText = looseFollowUp[1].trim()

    if (!purposeText) {
      const jsonMatch = /\{[^{}]{0,800}\}/.exec(raw)
      if (jsonMatch) {
        try {
          const obj = JSON.parse(jsonMatch[0])
          const pick = (...keys) => {
            for (const k of keys)
              if (typeof obj?.[k] === 'string' && obj[k].trim()) return obj[k].trim()
            return ''
          }
          purposeText = pick('目的', 'purpose')
          statusText = statusText || pick('状态', 'status')
          followUpText = followUpText || pick('待续', 'followUp', 'follow_up')
          needText = needText || pick('需求', 'need')
          kindText = kindText || pick('类型', 'kind')
          emotionTextRaw = emotionTextRaw || pick('情绪', 'emotion')
        } catch {}
      }
    }
  }
  const kind = kindMap[kindText] || (kindText ? 'share' : '')
  const need =
    needMap[String(needText).trim().slice(0, 2)] || needMap[String(needText).trim()] || ''
  const decision = /^(稍后|放弃|等待|记录|工作|跳过)/.exec(statusText)?.[1]
  const statusFinal = decision
    ? '跳过'
    : /待续/.test(statusText)
      ? '待续'
      : /完成/.test(statusText)
        ? '完成'
        : ''
  if (!purposeText && !kind && !statusFinal) return null
  const feelings = feelingsRaw ? parseFeelings(feelingsRaw, { need: need || '' }) : null
  return {
    purpose: clip(purposeText, 120),
    kind: kind || 'share',
    need: need || '',
    action: actionMap[kind] || '',
    emotionText: clip(emotionTextRaw, 30),
    status: statusFinal || '完成',
    ...(decision && { decision }),
    followUp: followUpText === '无' ? '' : clip(followUpText, 120),

    feelings,

    memoLoose: Boolean(!purpose && !kindRaw && !status && (purposeText || statusText)),
  }
}

export function addPendingPurpose(
  state,
  {
    at = 0,
    evidence = '',
    text = '',
    kind = 'curiosity',
    need = '',
    action = '',
    emotion = '',
    now = Date.now(),
    config = DEFAULT_PURPOSE_CONFIG,
  }: AddPendingPurposeOptions = {},
) {
  const clean = clip(text, 120)
  if (!clean || clean === '无') return null
  const existing = (Array.isArray(state.pending) ? state.pending : []).find(
    (p) => textSimilarity(p.text, clean) >= 0.7,
  )
  if (existing) {
    existing.hits = Math.min(99, (Number(existing.hits) || 0) + 1)
    existing.createdAt = existing.createdAt || now
    if (evidence && at > (existing.at || 0)) {
      existing.at = at
      existing.evidence = clip(evidence, 120)
    }
    if (need) existing.need = need
    if (action) existing.action = action
    if (emotion) existing.emotion = emotion
    return existing
  }
  const ttl =
    Math.max(1, Number(config.pendingTtlDays) || DEFAULT_PURPOSE_CONFIG.pendingTtlDays) * DAY
  const entry = {
    id: `p-${hashId(clean)}`,
    text: clean,
    kind: kind || 'curiosity',
    need: PURPOSE_NEEDS.includes(need) ? need : '',
    action: String(action || '').slice(0, 20),
    emotion: String(emotion || '').slice(0, 20),
    source: 'memo',
    at: Number(at) || 0,
    evidence: clip(evidence, 120),
    createdAt: now,
    expiresAt: now + ttl,
    hits: 0,
  }
  state.pending = [...(Array.isArray(state.pending) ? state.pending : []), entry].slice(-12)
  return entry
}

export function resolvePendingPurpose(state, text = '') {
  const clean = String(text ?? '').trim()
  if (!clean) return null
  const list = Array.isArray(state.pending) ? state.pending : []
  let best = null
  let bestScore = 0
  for (const p of list) {
    const score = textSimilarity(p.text, clean)
    if (score > bestScore) {
      best = p
      bestScore = score
    }
  }
  if (best && bestScore >= 0.5) {
    state.pending = list.filter((p) => p !== best)
    return best
  }
  return null
}
