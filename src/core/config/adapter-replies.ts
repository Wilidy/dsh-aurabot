const groupRanges = {
  interjectChance: [0, 1], engagedMax: [0, 10], cooldownSec: [0, 600],
  maxPerHour: [0, 30], mustMaxPerHour: [0, 100], burstMax: [1, 20],
  burstWindowSec: [30, 600], minRecentMessages: [0, 9999], activeWindowSec: [30, 86400],
} as const
const groupFlags = ['proactiveEnabled', 'engagedEnabled', 'ignoreAtOthers'] as const
const triggerFlags = ['private', 'mention', 'quote', 'name', 'forwardName', 'poke'] as const
const waitRanges = { quietSec: [1, 15], incompleteSec: [1, 30], threshold: [0, 1] } as const
const chatRanges = { maxInputWaitSec: [30, 90], dupSimilarity: [0, 1], turnTimeoutMinutes: [0, 180] } as const

type Settings = Record<string, unknown>
const object = (v: unknown): v is Settings => !!v && typeof v === 'object' && !Array.isArray(v)

function flags<K extends string>(input: Settings, keys: readonly K[]) {
  const out: Partial<Record<K, boolean>> = {}
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'boolean') out[key] = value
  }
  return out
}

function numbers<K extends string>(input: Settings, ranges: Record<K, readonly [number, number]>) {
  const out: Partial<Record<K, number>> = {}
  for (const key of Object.keys(ranges) as K[]) {
    const value = input[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    const [min, max] = ranges[key]
    const n = ['quietSec', 'incompleteSec', 'threshold', 'dupSimilarity', 'interjectChance'].includes(key)
      ? value : Math.round(value)
    out[key] = Math.min(max, Math.max(min, n))
  }
  return out
}

function groupSettings(input: Settings) {
  const group: {
    quietHours?: number[]
    guestQuietFrom?: string | null
    guestQuietTo?: string | null
  } = {}
  const hours = input.quietHours
  if (Array.isArray(hours) && hours.length === 2 && hours.every(n => Number.isInteger(n) && n >= 0 && n <= 23))
    group.quietHours = [...hours]
  for (const key of ['guestQuietFrom', 'guestQuietTo'] as const) {
    const time = input[key]
    if (time === null || time === '') group[key] = null
    else if (typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time))
      group[key] = time
  }
  return { ...group, ...flags(input, groupFlags), ...numbers(input, groupRanges) }
}

function chatSettings(input: Settings) {
  const triggers = object(input.triggers) ? flags(input.triggers, triggerFlags) : {}
  const inputWait = object(input.inputWait) ? numbers(input.inputWait, waitRanges) : {}
  return {
    ...flags(input, ['seedHistory'] as const),
    ...numbers(input, chatRanges),
    ...(Object.keys(triggers).length ? { triggers } : {}),
    ...(Object.keys(inputWait).length ? { inputWait } : {}),
  }
}

export type AdapterReplies = {
  group?: ReturnType<typeof groupSettings>
  chat?: ReturnType<typeof chatSettings>
}

export function adapterReplies(input: Settings): AdapterReplies {
  const group = object(input.group) ? groupSettings(input.group) : {}
  const chat = object(input.chat) ? chatSettings(input.chat) : {}
  return {
    ...(Object.keys(group).length ? { group } : {}),
    ...(Object.keys(chat).length ? { chat } : {}),
  }
}
