import { botKey } from './instance/registry.ts'

// 机器人档案绑定：某个连接（平台 + 实例名）想接哪一份档案（记忆和心情）。
// 没有绑定时按账号自动接（同一个号换了连接方式，自动接上旧档案）；
// 绑定后只接选定的那一份，清空绑定就回到自动。

/** 只用这个连接自己的档案，不自动接任何别的。 */
export const PROFILE_SELF = '@self'
/** 接「默认机器人」那份旧的共享记忆（还没分机器人存记忆时留下的）。 */
export const PROFILE_DEFAULT = '@default'

export interface ProfileBinding {
  platform: string
  botId: string
  /** PROFILE_SELF、PROFILE_DEFAULT，或另一个机器人的键（botKey(platform, botId)）。 */
  profile: string
}

export type ProfileSource =
  | { kind: 'self' }
  | { kind: 'default' }
  | { kind: 'bot'; platform: string; botId: string; key: string }

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''

function parseKey(key: string): { platform: string; botId: string } | null {
  if (!key.startsWith('[')) return null
  try {
    const parsed = JSON.parse(key)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string' &&
      parsed[0] &&
      parsed[1]
    )
      return { platform: parsed[0], botId: parsed[1] }
  } catch {}
  return null
}

/** 绑定指向哪里；指向无效、跨平台或指回自己时返回 null。 */
export function profileSource(binding: ProfileBinding | undefined): ProfileSource | null {
  if (!binding) return null
  if (binding.profile === PROFILE_SELF) return { kind: 'self' }
  if (binding.profile === PROFILE_DEFAULT) return { kind: 'default' }
  const parsed = parseKey(binding.profile)
  if (!parsed || parsed.platform !== binding.platform || parsed.botId === binding.botId) return null
  return { kind: 'bot', ...parsed, key: botKey(parsed.platform, parsed.botId) }
}

/** 清理配置里的绑定：去掉无效的，同一个连接只留最后一条。 */
export function normalizeProfileBindings(raw: unknown): ProfileBinding[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, ProfileBinding>()
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const platform = text((row as any).platform, 128)
    const botId = text((row as any).botId, 256)
    const profile = text((row as any).profile, 600)
    if (!platform || !botId || !profile) continue
    const binding = { platform, botId, profile }
    if (!profileSource(binding)) continue
    const key = botKey(platform, botId)
    out.delete(key)
    out.set(key, binding)
  }
  return [...out.values()]
}

export function profileBindingOf(
  cfg: { profileBindings?: ProfileBinding[] } | undefined,
  platform: string,
  botId: string,
): ProfileBinding | undefined {
  const rows = cfg?.profileBindings
  if (!Array.isArray(rows)) return undefined
  const found = rows.find((row) => row?.platform === platform && row?.botId === botId)
  return found && profileSource(found) ? found : undefined
}

/** 返回改过的绑定列表；profile 为空表示清空，回到自动。 */
export function withProfileBinding(
  rows: ProfileBinding[] | undefined,
  platform: string,
  botId: string,
  profile: string | null | undefined,
): ProfileBinding[] {
  const rest = (Array.isArray(rows) ? rows : []).filter(
    (row) => !(row?.platform === platform && row?.botId === botId),
  )
  if (!profile) return rest
  return normalizeProfileBindings([...rest, { platform, botId, profile }])
}

/** 两份配置之间，绑定有变化的连接。 */
export function changedProfileBindings(
  next: ProfileBinding[] | undefined,
  previous: ProfileBinding[] | undefined,
): Array<{ platform: string; botId: string }> {
  const index = (rows: ProfileBinding[] | undefined) =>
    new Map(
      (Array.isArray(rows) ? rows : []).map((row) => [botKey(row.platform, row.botId), row]),
    )
  const a = index(next)
  const b = index(previous)
  const out: Array<{ platform: string; botId: string }> = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const row = a.get(key) || b.get(key)
    if (a.get(key)?.profile !== b.get(key)?.profile)
      out.push({ platform: row!.platform, botId: row!.botId })
  }
  return out
}
