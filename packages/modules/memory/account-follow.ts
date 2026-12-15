import { roomKey, roomOf } from '../../../src/core/bot/room.ts'
import { parseBotOverrideKey } from '../../../src/core/config/bot-overrides.ts'
import type { MemoryState } from '../../../src/types/memory.ts'

// 同一个平台账号（platform + selfId）可能先后挂在不同的连接实例下，
// 比如手动 OneBot 换成 NotRainMeow 自动接入。记忆库按实例名分开存，
// 这里负责把同一个号在别的实例下留下的记忆并到当前实例里，原来那份保持不动。

export const MERGE_META = 'accountMerges'
/** 这份记忆上次是被哪个号用的：{ platform, selfId }，换实例后靠它认出是同一个号。 */
export const ACCOUNT_META = 'account'

const isPlain = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const blank = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlain(value) && Object.keys(value).length === 0)

/** 把指向 fromBotIds 的房间键（无论是值还是对象键）改成 toBotId 下的房间键。 */
export function rekeyState<T>(
  state: T,
  platform: string,
  fromBotIds: ReadonlySet<string>,
  toBotId: string,
): T {
  const rekey = (text: string) => {
    const room = roomOf(text)
    if (!room || room.platform !== platform || !fromBotIds.has(room.botId)) return text
    if (room.botId === toBotId) return text
    return roomKey({ platform, botId: toBotId, type: room.kind, id: room.id })
  }
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return rekey(value)
    if (Array.isArray(value)) return value.map(walk)
    if (!isPlain(value)) return value
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value)) {
      const nextKey = rekey(key)
      const nextValue = walk(inner)
      out[nextKey] =
        nextKey in out && isPlain(out[nextKey]) && isPlain(nextValue)
          ? fillBlanks(out[nextKey] as Record<string, unknown>, nextValue)
          : nextKey in out
            ? out[nextKey]
            : nextValue
    }
    return out
  }
  return walk(state) as T
}

function fillBlanks(target: Record<string, unknown>, source: Record<string, unknown>) {
  const out = { ...target }
  for (const [key, value] of Object.entries(source)) {
    if (blank(out[key]) && !blank(value)) out[key] = structuredClone(value)
  }
  return out
}

const idList = (list: unknown[]) =>
  list.every((x) => isPlain(x) && typeof x.id === 'string' && x.id)

function unionById(target: any[], source: any[]) {
  const seen = new Set(target.map((x) => x.id))
  const extra = source.filter((x) => !seen.has(x.id)).map((x) => structuredClone(x))
  if (!extra.length) return { list: target, added: 0 }
  const list = [...target, ...extra]
  if (list.every((x) => typeof x.at === 'number')) list.sort((a, b) => a.at - b.at)
  return { list, added: extra.length }
}

/**
 * 把 source 并进 target：带 id 的列表按 id 取并集，字典按键补齐，
 * 两边都有的以 target 为准，只用 source 补 target 里空着的字段。
 */
export function mergeMemoryStates(target: MemoryState, source: MemoryState) {
  const out: Record<string, any> = structuredClone(target || { items: [] })
  out.items ||= []
  let added = 0
  for (const [key, value] of Object.entries(source || {})) {
    if (key === 'rev' || key === MERGE_META || key === ACCOUNT_META) continue
    const mine = out[key]
    if (blank(mine)) {
      if (!blank(value)) {
        out[key] = structuredClone(value)
        added += Array.isArray(value)
          ? value.length
          : isPlain(value)
            ? Object.keys(value).length
            : 1
      }
      continue
    }
    if (Array.isArray(mine) && Array.isArray(value)) {
      if (idList(mine) && idList(value)) {
        const merged = unionById(mine, value)
        out[key] = merged.list
        added += merged.added
      }
      continue
    }
    if (isPlain(mine) && isPlain(value)) {
      const next = { ...mine }
      for (const [inner, entry] of Object.entries(value)) {
        if (!(inner in next) || blank(next[inner])) {
          if (!blank(entry)) {
            next[inner] = structuredClone(entry)
            added++
          }
        } else if (isPlain(next[inner]) && isPlain(entry)) {
          next[inner] = fillBlanks(next[inner], entry)
        }
      }
      out[key] = next
    }
  }
  return { state: out as MemoryState, added }
}

const itemSelfIds = (state: MemoryState | undefined) =>
  new Set(
    (state?.items || [])
      .map((item) => (typeof item?.selfId === 'string' ? item.selfId.trim() : ''))
      .filter(Boolean),
  )

/** 记忆库里记下的条目都来自同一个号时，返回这个号。 */
export function soleSelfId(state: MemoryState | undefined): string {
  const ids = itemSelfIds(state)
  return ids.size === 1 ? [...ids][0] : ''
}

/** 记忆里出现过的、某个平台下的实例名。 */
export function roomBotIds(state: unknown, platform: string): Set<string> {
  const found = new Set<string>()
  const visit = (value: unknown) => {
    if (typeof value === 'string') {
      const room = roomOf(value)
      if (room?.platform === platform) found.add(room.botId)
    } else if (Array.isArray(value)) value.forEach(visit)
    else if (isPlain(value))
      for (const [key, inner] of Object.entries(value)) {
        visit(key)
        visit(inner)
      }
  }
  visit(state)
  return found
}

export interface FollowSource {
  scope: string
  fromBotIds: Set<string>
}

/**
 * 找出同一个号在别的实例下留下的记忆库。
 * selfIdOf 返回某个实例的号（读不到返回空串）；空作用域（默认机器人）
 * 只在里面的条目全都来自这个号时才算。
 */
export function followSources({
  target,
  scopes,
  selfIdOf,
  stateOf,
}: {
  target: { platform: string; botId: string; selfId: string; key: string }
  scopes: string[]
  selfIdOf: (platform: string, botId: string) => string
  stateOf: (scope: string) => MemoryState | undefined
}): FollowSource[] {
  if (!target.selfId || target.platform === 'sandbox') return []
  const out: FollowSource[] = []
  for (const scope of scopes) {
    if (scope === target.key) continue
    if (scope === '') {
      const state = stateOf('')
      if (soleSelfId(state) !== target.selfId) continue
      const botIds = roomBotIds(state, target.platform)
      if (!botIds.size) continue
      out.push({ scope, fromBotIds: botIds })
      continue
    }
    const parsed = parseBotOverrideKey(scope)
    if (!parsed || parsed.platform !== target.platform) continue
    const state = stateOf(scope)
    const account = state?.[ACCOUNT_META]
    const recorded = account?.platform === parsed.platform ? String(account.selfId || '') : ''
    const selfId = selfIdOf(parsed.platform, parsed.botId) || recorded || soleSelfId(state)
    if (selfId !== target.selfId) continue
    out.push({ scope, fromBotIds: new Set([parsed.botId]) })
  }
  return out
}

/**
 * 连接手动绑定了档案时要接的记忆库：只有选定的那一份。
 * 绑定成「只用自己的」、或者选的那份还没有记忆库时，返回空列表。
 */
export function boundSources({
  target,
  source,
  scopes,
  stateOf,
}: {
  target: { platform: string; botId: string; key: string }
  source:
    | { kind: 'self' }
    | { kind: 'default' }
    | { kind: 'bot'; platform: string; botId: string; key: string }
  scopes: string[]
  stateOf: (scope: string) => MemoryState | undefined
}): FollowSource[] {
  if (source.kind === 'self') return []
  if (source.kind === 'default') {
    if (!scopes.includes('') || target.key === '') return []
    return [{ scope: '', fromBotIds: roomBotIds(stateOf(''), target.platform) }]
  }
  if (source.platform !== target.platform || source.key === target.key) return []
  if (!scopes.includes(source.key)) return []
  return [{ scope: source.key, fromBotIds: new Set([source.botId]) }]
}
