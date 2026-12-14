export type Order = { groups: string[]; items: Record<string, string[]>; workbench: string[] }
export const emptyOrder = (): Order => ({ groups: [], items: {}, workbench: [] })
export function mergedOrder(defaults: string[], saved: string[] = []) {
  return [...new Set([...saved.filter((id) => defaults.includes(id)), ...defaults])]
}
export function ordered(state: Order, scope: string, defaults: string[]) {
  return mergedOrder(
    defaults,
    scope === 'workbench'
      ? state.workbench
      : scope === 'groups'
        ? state.groups
        : state.items[scope] || [],
  )
}
export function moveEntry(
  state: Order,
  scope: string,
  id: string,
  toScope: string,
  target: string,
  defaults: string[],
): Order {
  if (scope !== toScope || !defaults.includes(target) || !defaults.includes(id) || id === target)
    return state
  const ids = ordered(state, scope, defaults)
  const destination = ids.indexOf(target)
  ids.splice(ids.indexOf(id), 1)
  ids.splice(destination, 0, id)
  return scope === 'groups'
    ? { ...state, groups: ids }
    : scope === 'workbench'
      ? { ...state, workbench: ids }
      : { ...state, items: { ...state.items, [scope]: ids } }
}
export function resetOrder(state: Order, scope?: string): Order {
  if (!scope) return emptyOrder()
  if (scope === 'groups' || scope === 'workbench') return { ...state, [scope]: [] }
  const items = { ...state.items }
  delete items[scope]
  return { ...state, items }
}
export function appendToBottom(state: Order, scope: string, id: string, defaults: string[]): Order {
  if (!defaults.includes(id)) return state
  const ids = ordered(state, scope, defaults).filter((item) => item !== id)
  ids.push(id)
  return scope === 'groups'
    ? { ...state, groups: ids }
    : scope === 'workbench'
      ? { ...state, workbench: ids }
      : { ...state, items: { ...state.items, [scope]: ids } }
}
export const ARCHIVED_STORAGE_KEY = 'aurabot.nav-archived'
export const NAV_ARCHIVE_EVENT = 'aurabot:nav-archive-changed'
export const NAV_ORDER_EVENT = 'aurabot:nav-order-changed'
export const SETTINGS_GROUP_NAMES = ['控制台', '平台', '服务', '内置插件', '插件'] as const
const visibleKey = 'aurabot.nav-kept-visible'
const environmentServices = new Set(['browser', 'ffmpeg', 'silk', 'python'])
export function environmentReady(mod): boolean {
  return Boolean(
    mod?.builtin &&
    mod.enabled &&
    mod.running &&
    environmentServices.has(mod.id) &&
    (mod.serviceState === 'configured' || mod.serviceState === 'ready'),
  )
}
export function readArchived(key = ARCHIVED_STORAGE_KEY): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(raw) ? [...new Set(raw.filter((id) => typeof id === 'string' && id))] : []
  } catch {
    return []
  }
}
export const readKeptVisible = () => readArchived(visibleKey)
export function writeArchived(ids: string[], restored: string[] = []) {
  const next = [...new Set(ids)]
  try {
    const keep = new Set([...readKeptVisible(), ...restored])
    for (const id of next) keep.delete(id)
    localStorage.setItem(visibleKey, JSON.stringify([...keep]))
    localStorage.setItem(ARCHIVED_STORAGE_KEY, JSON.stringify(next))
  } catch {}
  try {
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent(NAV_ARCHIVE_EVENT, { detail: next }))
  } catch {}
}
export function writeOrder(order: Order) {
  try {
    localStorage.setItem('aurabot.navOrder', JSON.stringify(order))
  } catch {}
  try {
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent(NAV_ORDER_EVENT, { detail: order }))
  } catch {}
}
export function readOrder(): Order {
  try {
    const data = JSON.parse(localStorage.getItem('aurabot.navOrder') || '{}')
    const strings = (value) =>
      Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
    const groups = strings(data.groups)
    const items = Object.fromEntries(
      Object.entries(data.items || {}).map(([key, value]) => [key, strings(value)]),
    )
    if ('人格与聊天' in items) {
      items['内置插件'] ??= items['人格与聊天']
      delete items['人格与聊天']
    }
    const workbench = strings(data.workbench)
    return {
      groups: groups.includes('人格与聊天') ? [] : groups,
      workbench: workbench.includes('global') ? workbench : [],
      items,
    }
  } catch {
    return emptyOrder()
  }
}
export const collapsedFor = (_wide: boolean, narrow: boolean, manual: boolean | null) =>
  !narrow && manual === true
