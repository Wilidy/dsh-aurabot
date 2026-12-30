import { DAY, HOUR, MINUTE, clip, isPlainObject } from './types.ts'
import { hashId, textSimilarity, tokenSet, isRoutineDeparture } from '../plan/materials.ts'

const phases = ['ready', 'later', 'waiting', 'fulfilled', 'dropped', 'noted', 'working', 'expired'] as const
type Phase = (typeof phases)[number]
export interface Motive {
  id: string
  event: string
  text: string
  reason: string
  target: string
  at: number
  due: number
  expires: number
  strength: number
  phase: Phase
  changed: number
  attempts: number
}
const stamp = (v: unknown) => (Number.isSafeInteger(v) && Number(v) > 0 ? Number(v) : 0)
const bounded = (n: number) => Math.max(0, Math.min(1, Number(n) || 0))
const active = (row: Motive) => row.phase === 'ready' || row.phase === 'later'

export function normalizeMotives(raw, now = Date.now()): Motive[] {
  const rows = new Map<string, Motive>()
  for (const r of Array.isArray(raw) ? raw.slice(-64) : []) {
    if (!isPlainObject(r) || !r.id || !r.text || !r.at || !phases.includes(r.phase)) continue
    if (!stamp(r.expires) || !stamp(r.changed) || r.expires < now - 14 * DAY) continue
    const row: Motive = {
      id: clip(r.id, 44),
      event: clip(r.event, 44),
      text: clip(r.text, 120),
      reason: clip(r.reason, 120),
      target: clip(r.target, 24),
      phase: r.phase,
      at: stamp(r.at),
      due: stamp(r.due),
      expires: stamp(r.expires),
      strength: bounded(r.strength),
      changed: stamp(r.changed),
      attempts: Math.min(10, stamp(r.attempts)),
    }
    if (row.expires <= now && active(row)) row.phase = 'expired'
    rows.set(row.id, row)
  }
  return [...rows.values()].sort((a, b) => a.changed - b.changed).slice(-48)
}

export function motiveStrength(row: Motive, now: number) {
  if (!active(row) || now < row.due || now >= row.expires) return 0
  const age = (now - row.due) / Math.max(MINUTE, row.expires - row.due)
  return bounded(row.strength * Math.pow(0.5, age * 2))
}

// Relative plans use the timestamp of the original message, never the time of the poll.
export function motiveWindow(material, at: number) {
  const text = String(material?.text || '')
  const planned = /(?:明天|明早|明晚|后天|今天|今晚|下周|下星期|周[一二三四五六日天])/.test(text)
  if (planned && /考试|面试|复试|手术|复查|开会|汇报|比赛|演出|出差|答辩|去医院|出发/.test(text)) {
    const day = new Date(at)
    const weekday = /(?:周|星期)([一二三四五六日天])/.exec(text)?.[1]
    if (/下周|下星期/.test(text) || weekday) {
      const target = weekday ? '一二三四五六日天'.indexOf(weekday) + 1 : 1
      let shift = Math.min(7, target) - (day.getDay() || 7)
      if (/下周|下星期/.test(text) || shift < 0) shift += 7
      day.setDate(day.getDate() + shift)
    } else day.setDate(day.getDate() + (/后天/.test(text) ? 2 : /明天|明早|明晚/.test(text) ? 1 : 0))
    day.setHours(/晚上|今晚|明晚/.test(text) ? 22 : /早上|上午|明早/.test(text) ? 13 : 18, 0, 0, 0)
    const due = Math.max(at, day.getTime())
    return { due, expires: due + 2 * DAY }
  }
  const ttl =
    material?.kind === 'memory'
      ? 21 * DAY
      : material?.source === 'feed'
        ? 3 * DAY
        : /天气|好冷|好热|下雨|刮风|没什么风|吃什么|在干嘛|吃饭没/.test(text)
          ? 2 * HOUR
          : material?.kind === 'member'
            ? 6 * HOUR
            : 2 * DAY
  return { due: at, expires: at + ttl }
}

export function contactSeed(state, now: number) {
  const last = Number(state.lastInboundAt) || 0
  if (!last || now - last < 2 * DAY || state.lastSentAt > last) return null
  return {
    kind: 'care',
    source: 'interval',
    at: last,
    sourceId: 'contact-' + last,
    need: 'connect',
    action: 'care',
    weight: 1.1,
    text: '想听听对方最近的近况',
    evidence: '上次收到对方消息后一直没有再聊过',
  }
}

export function prepareMotives(
  state,
  materials,
  now: number,
  { friend = false, interests = [], avoided = [], rapport = 60, affect = null, closed = null }: any = {},
) {
  const book = normalizeMotives(state.motives, now)
  const byId = new Map(book.map((row) => [row.id, row]))
  const sources = new Map<string, any>(materials.map((m) => [String(m.id), m]))
  const matches = (topic: string) => {
    const words = tokenSet(topic)
    return interests.some((w) => [...tokenSet(w)].some((t) => words.has(t)))
  }
  const selected = new Set<string>()
  const liveEvents = new Set<string>()
  function weigh(candidate) {
    const special =
      candidate.fromPending ||
      ['interval', 'reminder', 'work'].includes(candidate.source) ||
      candidate.kind === 'memory-follow-up'
    const source =
      sources.get(candidate.evidenceId || candidate.sourceId) ||
      materials.find(
        (m) =>
          m.at === candidate.at &&
          (m.text === candidate.evidence ||
            (candidate.evidence && textSimilarity(m.text, candidate.evidence) > 0.6)),
      )
    // Archived/deleted facts and retired persona-only hypotheses cannot surface from old goals.
    if (!source && !special) return false
    if (
      source &&
      (isRoutineDeparture(source.text) ||
        source.meta?.type === 'group' ||
        (source.kind === 'member' && source.source !== 'feed'))
    )
      return false
    const reason = clip(source?.text || candidate.evidence || candidate.text, 120)
    const original = stamp(source?.at || candidate.at || candidate.createdAt) || now
    // An asynchronous memory read can be a few milliseconds newer than the tick.
    const at = original - now <= 5000 ? Math.min(now, original) : original
    const event = hashId(
      [
        source?.id || candidate.sourceId || candidate.id,
        source?.kind === 'memory' ? 0 : original,
        reason,
      ].join('|'),
    )
    const id = 'event-' + event
    const last = byId.get(id)
    liveEvents.add(id)
    if ((last && !active(last)) || selected.has(id)) return false
    const window = special
      ? {
          due: candidate.source === 'interval' ? at + 2 * DAY : stamp(candidate.createdAt) || now,
          expires: stamp(candidate.expiresAt) || now + 7 * DAY,
        }
      : motiveWindow(source, at)
    const phase = closed?.(reason, at, candidate)
    const interest = matches(reason) ? 0.22 : 0
    const comfort =
      bounded(rapport / 100) * 0.2 - 0.12 - (avoided.some((w) => reason.toLowerCase().includes(w)) ? 0.4 : 0)
    const energy = affect ? ((affect.energy ?? 78) - 78 - ((affect.pressure ?? 14) - 14)) / 500 : 0
    const row: Motive = last || {
      id,
      event,
      text: clip(source?.motive || candidate.text, 120),
      reason,
      at,
      target: friend ? '朋友' : '主人',
      ...window,
      changed: now,
      strength: bounded(0.42 + interest + comfort + energy + candidate.weight * 0.16),
      phase: 'ready',
      attempts: 0,
    }
    if (phase === 'declined') row.phase = 'dropped'
    if (phase === 'answered' || phase === 'asked') row.phase = 'fulfilled'
    if (row.expires <= now) row.phase = 'expired'
    byId.set(id, row)
    const strength = motiveStrength(row, now)
    if (!strength) return false
    selected.add(id)
    candidate.at = row.at
    candidate.motiveId = row.id
    candidate.text = row.text
    candidate.evidence = row.reason
    candidate.weight *= strength * (interest ? 1.35 : 1)
    return true
  }
  function save() {
    for (const r of byId.values()) {
      if (active(r) && !liveEvents.has(r.id)) byId.delete(r.id)
    }
    state.motives = normalizeMotives([...byId.values()], now)
  }
  return { weigh, save }
}

const decisions: Record<string, Phase> = {
  稍后: 'later',
  等待: 'waiting',
  放弃: 'dropped',
  记录: 'noted',
  工作: 'working',
  跳过: 'waiting',
}
export function finishMotive(state, planned, outcome, memo, now, config) {
  if (outcome !== 'sent' && outcome !== 'silent') {
    state.lastDecision = ''
    return
  }
  const row: Motive = state.motives?.find((m) => m.id === planned?.motiveId)
  const action: Phase = outcome === 'sent' ? 'fulfilled' : decisions[memo?.decision] || 'waiting'
  if (row) {
    row.phase = action
    row.changed = now
    row.attempts++
    if (action === 'later') {
      row.due = now + Math.max(30 * MINUTE, Number(config.gapMinMs) || 0)
      if (row.attempts >= 2 || row.due >= row.expires) row.phase = 'expired'
    }
  }
  state.lastDecision = action
  if (outcome === 'silent' && memo?.decision === '等待') state.waitForInboundAt = now
  else state.waitForInboundAt = 0
}
