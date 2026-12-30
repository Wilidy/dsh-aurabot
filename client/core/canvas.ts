import { adapterLabel, adapterSearchAlias } from './ui/adapter-label.ts'
import { groupOrder } from './group-order.ts'
import { NAV_ALIAS } from './nav-tabs.ts'
import type { CanvasTree, CanvasGroup, CanvasInstance } from '../../src/core/config/canvas/types.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { isGroupPlugin, rootSingleton, siblingOrder } from '../../src/core/config/canvas/placement.ts'

export type GroupEntry = CanvasGroup | CanvasInstance
export type GroupCatalog = Omit<CanvasTree, 'format'> & { configRevision?: number }

export function instanceDirectory(tree: GroupCatalog, moduleId?: string) {
  const { children, nodes } = groupOrder(tree)
  const items: { row: CanvasInstance; path: string; status: string }[] = []
  function visit(group: CanvasGroup, prefix: string, paused: boolean) {
    const path = prefix ? prefix + ' / ' + group.label : group.label
    const frozen = paused || !group.enabled
    for (const row of children.get(group.id) || []) {
      if ('parentId' in row) visit(row, path, frozen)
      else if (moduleId === undefined || row.moduleId === moduleId) {
        items.push({ row, path, status: row.enabled === false ? '已停用' : frozen ? '已暂停' : '已启用' })
      }
    }
  }
  const root = nodes.get(tree.rootId)
  if (root && 'parentId' in root) visit(root, '', false)
  return items
}

export function groupView(tree: GroupCatalog, selected: string) {
  const groups = new Map(tree.groups.map(row => [row.id, row]))
  const current = groups.get(selected) ?? groups.get(tree.rootId)!
  const path = (group: CanvasGroup) => {
    const result: CanvasGroup[] = []
    for (let row = group; row; row = groups.get(row.parentId)) result.push(row)
    return result.reverse()
  }
  const breadcrumbs = path(current)
  const children: GroupEntry[] = [
    ...tree.groups.filter(row => row.parentId === current.id),
    ...tree.instances.filter(row => row.groupId === current.id),
  ].sort(siblingOrder)
  const subgroups = new Map<string, CanvasGroup[]>()
  for (const row of tree.groups) {
    const siblings = subgroups.get(row.parentId) ?? []
    siblings.push(row)
    subgroups.set(row.parentId, siblings)
  }
  const ordered: CanvasGroup[] = []
  const pending = [groups.get(tree.rootId)!]
  while (pending.length) {
    const row = pending.pop()!
    ordered.push(row)
    pending.push(...(subgroups.get(row.id) ?? []).sort((a, b) => b.order - a.order))
  }
  const destinations = ordered.map(row => {
    const chain = path(row)
    return {
      label: chain.map(group => group.label).join(' / '),
      value: row.id,
      ancestors: chain.map(group => group.id),
    }
  })
  return {
    current, children, breadcrumbs,
    frozen: breadcrumbs.some(row => !row.enabled),
    destinations: (id: string) => destinations.filter(option => !option.ancestors.includes(id)),
    shift(index: number, by: -1 | 1) {
      if (!children[index + by]) return
      return {
        type: 'move', id: children[index].id, groupId: current.id,
        before: children[index + (by === -1 ? -1 : 2)]?.id,
      } as const
    },
  }
}

export function groupRegistrations(children: GroupEntry[], modules: any[]) {
  const byId = new Map(modules.map(row => [row.id, row]))
  const entries = new Map<string, { label: string; status: any; instance: CanvasInstance }>()
  for (const row of children) {
    if ('parentId' in row) continue
    const mod = byId.get(row.moduleId)
    const instance = row.instance ? mod?.instances?.find(item => item.id === row.instance) : mod
    const name = mod?.name || row.moduleId
    entries.set(row.id, {
      instance: row, status: instance?.running ? instance : undefined,
      label: row.label || (row.instance ? name + ' · ' + row.instance.slice(0, 8) : name),
    })
  }
  const list = [...entries.values()]
  const count = (get: (item: any) => string[]) =>
    list.reduce((n, { status }) => n + (status ? get(status)?.length ?? 0 : 0), 0)
  return {
    entries, list,
    services: count(row => row.services),
    commands: count(row => row.commands),
    tools: count(row => row.tools),
    renderers: count(row => row.renderers?.components),
  }
}

export const platformSearch = '适配器'

export function creationActions(canvas, id: string) {
  return [
    { icon: 'add', label: '添加插件', run: () => canvas.pick(id) },
    { icon: 'connect', label: '添加机器人', run: () => canvas.pick(id, platformSearch) },
    { icon: 'instances', label: id === canvas.tree?.rootId ? '新建分组' : '新建子分组', run: () => canvas.add(id) },
  ] as const
}

export function displayNameKey(tab: { id: string; instance?: string; ext?: string; page?: unknown }, moduleId?: string) {
  if (tab.page) return tab.id
  if (tab.instance && (tab.ext || moduleId)) return (tab.ext || moduleId) + '@' + tab.instance
  return moduleId || tab.ext || tab.id
}

export function isPlatformAdapter(row?: { id: string; kind?: string; navigationKind?: string }) {
  return !!row && row.id !== sandboxAdapterId && (row.kind === 'adapter' || row.navigationKind === 'adapter')
}

export function moveOptions(tree: GroupCatalog, mods: any[], target: string) {
  const available = new Set(mods.filter(m => isGroupPlugin(m.id) && !isPlatformAdapter(m)).map(m => m.id))
  return instanceDirectory(tree).filter(({ row }) => row.groupId !== target && available.has(row.moduleId))
}

export function pluginQuery(query: string) {
  const search = query.trim().toLowerCase()
  const platforms = search.startsWith(platformSearch)
  const match = platforms ? search.slice(platformSearch.length).trim() : search
  return { platforms, match, terms: match.split(/\s+/) }
}

export function groupPlugins(tree: GroupCatalog, mods: any[], query: string, groupId = tree.rootId) {
  const existing = new Set(tree.instances.map(row => row.moduleId))
  const items = mods.filter(row => !['chat', 'chat-tools', 'image-recovery', 'gallery', sandboxAdapterId].includes(row.id))
  if (!items.some(row => row.id === 'filter'))
    items.unshift({ id: 'filter', name: '过滤器', reusable: true, builtin: true })
  const { platforms, match, terms } = pluginQuery(query)
  const label = row => row.id === 'stickers' ? '图库插件' : isPlatformAdapter(row) ? adapterLabel(row) : row.name || row.id
  const rank = (name: string, id: string) => {
    if (!match) return 0
    const keys = [name, id, id.split('/').pop() || '', adapterSearchAlias(id)].map(value => value.toLowerCase())
    if (keys.includes(match)) return 0
    if (keys.some(key => key.startsWith(match))) return 1
    if (keys.some(key => key.includes(match))) return 2
    return 3
  }
  const matches = items.filter(row => {
    if (platforms && !isPlatformAdapter(row)) return false
    if (!match) return true
    const alias = row.id === 'stickers' || row.id === 'memory' ? NAV_ALIAS[row.id] :
      isPlatformAdapter(row) ? adapterSearchAlias(row.id) : ''
    const text = [label(row), alias, row.name, row.id, row.author, row.description].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  }).map(row => ({
    id: row.id, name: label(row), description: row.description || '',
    kind: row.navigationKind || row.kind || 'plugin',
    localDevelopment: !!row.localDevelopment,
    source: row.localDevelopment ? '本地插件' : row.community || !row.builtin ? '社区插件' : '内置插件',
    reason: rootSingleton(row.id) && groupId !== tree.rootId ? '仅限全局设置' : ((!row.reusable || rootSingleton(row.id)) && existing.has(row.id))
      ? '仅允许一份配置' : '',
  }))
  const order = ['adapter-onebot', 'adapter-bilibili', 'adapter-telegram', 'adapter-qq-official']
  const priority = (id: string) => {
    const index = order.indexOf(id.split('/').pop()!)
    return index < 0 ? order.length : index
  }
  const scores = new Map(matches.map(row => [row.id, rank(row.name, row.id)]))
  return matches.sort((a, b) =>
    Number(Boolean(a.reason)) - Number(Boolean(b.reason)) ||
    scores.get(a.id) - scores.get(b.id) ||
    priority(a.id) - priority(b.id) ||
    a.name.localeCompare(b.name, 'zh-CN'))
}
