import { readJson, writeJson } from '../../../src/core/store/index.ts'
import {
  deriveEmotionVector,
  normalizeEmotions,
  resolveEmotion,
  topEmotion,
} from '../../../src/persona/emotions.ts'

const hour = 3600000
const clamp = (n: number) => Math.max(0, Math.min(100, n))
const number = (raw, base) => (Number.isFinite(raw) ? Number(raw) : base)
const baseline = { activation: 36, energy: 78, pressure: 14, satisfaction: 55 }
type Change = { delta?: number; boost?: Record<string, number>; outcome?: string; duration?: number }
type Affect = {
  value: number
  activation: number
  energy: number
  pressure: number
  satisfaction: number
  at: number
  emotions: Record<string, number>
}

// No reasons, account or channel identifiers are written into this shared state.
export function affectAt(raw, config, now = Date.now()): Affect {
  const base = clamp(number(config?.base, 60))
  const half = Math.max(0.1, number(config?.halfLifeHours, 6))
  const age = Math.max(0, now - number(raw?.at, now)) / hour
  const decay = (key, rest, h) => clamp(rest + (number(raw?.[key], rest) - rest) * Math.pow(0.5, age / h))
  const emotions = normalizeEmotions(config?.emotions)
  const vector = deriveEmotionVector({
    emotions,
    halfLifeHours: half,
    now,
    vector: raw?.emotions,
    at: raw?.emotionsAt || raw?.at,
  }).vector
  return {
    value: decay('value', base, half),
    activation: decay('activation', baseline.activation, half * 0.4),
    energy: decay('energy', baseline.energy, half * 0.85),
    pressure: decay('pressure', baseline.pressure, half * 0.6),
    satisfaction: decay('satisfaction', baseline.satisfaction, half * 1.4),
    emotions: vector,
    at: now,
  }
}
export function affectEvent(s: Affect, event: Change, config): Affect {
  const emotions = normalizeEmotions(config?.emotions)
  const next = { ...s }
  const delta = Math.max(-25, Math.min(25, number(event.delta, 0)))
  next.value += delta
  next.satisfaction += delta * 0.62
  next.activation += Math.abs(delta) * 0.38
  next.pressure -= delta * 0.45
  if (event.boost) {
    next.emotions = deriveEmotionVector({
      vector: s.emotions,
      at: s.at,
      now: s.at,
      boost: event.boost,
      emotions,
    }).vector
    for (const [key, weight] of Object.entries(event.boost)) {
      const item = emotions.find((e) => e.key === resolveEmotion(emotions, key))
      if (!item) continue
      const strength = Math.max(0, Math.min(1, number(weight, 0.4)))
      next.activation += (item.arousal * 100 - s.activation) * 0.36 * strength
      next.pressure -= item.valence * strength * 9
      next.satisfaction += item.valence * strength * 7
    }
  }
  if (event.outcome) {
    const cost = Math.min(14, 1 + Math.log1p(Math.max(0, number(event.duration, 0)) / 60000) * 3)
    next.energy -= cost
    if (event.outcome === 'completed') {
      next.satisfaction += cost
      next.pressure -= cost * 0.4
    }
    if (['failed', 'timeout'].includes(event.outcome)) {
      next.pressure += cost
      next.satisfaction -= cost * 0.5
    }
  }
  for (const key of ['value', ...Object.keys(baseline)]) next[key] = clamp(next[key])
  return next
}

export function describeAffect(s: Affect, config) {
  const list = normalizeEmotions(config?.emotions)
  const active = list
    .filter((e) => s.emotions[e.key] >= 0.18)
    .sort((a, b) => s.emotions[b.key] - s.emotions[a.key])
    .slice(0, 3)
    .map((e) => e.label)
  const nuance = [
    active.length ? '同时有些' + active.join('、') : '',
    s.energy < 42 ? '有些疲惫，可以简短些' : '',
    s.pressure > 60 ? '还绷着一点，慢慢放松' : '',
    s.satisfaction > 78 ? '有些满足' : s.satisfaction < 28 ? '期待落空了' : '',
    s.activation > 68 ? '兴致正高' : '',
  ].filter(Boolean)
  return {
    ...s,
    value: Math.round(s.value),
    nuance: nuance.join('，'),
    emotionTop: topEmotion(s.emotions, list),
    emotionsItems: list.map((e) => ({ ...e, value: s.emotions[e.key] || 0 })),
  }
}
export function createAffect(file: string, config: () => any) {
  let state = readJson(file, null)
  const read = (initial, now = Date.now()) => {
    // Seed from the original account snapshot once, without copying reasons to another account.
    if (!state) state = affectAt(initial, config(), now)
    return affectAt(state, config(), now)
  }
  return {
    current: (initial) => describeAffect(read(initial), config()),
    change(initial, event: Change, now = Date.now()) {
      const next = affectEvent(read(initial, now), event, config())
      writeJson(file, next)
      state = next
    },
  }
}

export function affectEffects(base, s: Affect) {
  const extra =
    (s.activation - baseline.activation) * 0.004 +
    (s.energy - baseline.energy) * 0.005 -
    (s.pressure - baseline.pressure) * 0.003 +
    (s.satisfaction - baseline.satisfaction) * 0.002
  const ratio = Math.max(0.68, Math.min(1.25, 1 + extra))
  return {
    ...base,
    chatty: base.chatty * ratio,
    delay: base.delay / Math.sqrt(ratio),
    sticker: base.sticker * Math.sqrt(ratio),
    voice: base.voice * Math.sqrt(ratio),
  }
}
