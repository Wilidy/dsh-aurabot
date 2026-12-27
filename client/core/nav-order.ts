import { navSections } from './nav-sections.ts'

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
  if (scope === 'sections') {
    for (const section of navSections) delete items[section.id]
  }
  if (scope === '控制台' || scope === 'sections')
    for (const key of Object.keys(items)) if (key.startsWith('global-position:')) delete items[key]
  return { ...state, items }
}
export const NAV_ORDER_EVENT = 'aurabot:nav-order-changed'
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
    if (items['控制台']) {
      for (const { id, tabs } of navSections) {
        const previous = items['控制台'].filter(tab => tabs.includes(tab))
        if (previous.length) items[id] ??= previous
      }
      delete items['控制台']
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
