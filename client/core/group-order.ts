import type { GroupCatalog, GroupEntry } from './canvas.ts'
import { rootSingleton, siblingOrder } from '../../src/core/config/canvas/placement.ts'

export const GLOBAL_LINK = ':global-settings'
export const globalOrderKey = (rootId: string) => 'global-position:' + rootId
export type Edge = 'before' | 'after' | 'inside'
export const rowParent = (row: GroupEntry) => 'parentId' in row ? row.parentId : row.groupId

export function groupOrder(tree: GroupCatalog, preceding?: readonly string[]) {
  const nodes = new Map<string, GroupEntry>()
  const children = new Map<string, GroupEntry[]>(tree.groups.map(g => [g.id, []]))
  for (const row of [...tree.groups, ...tree.instances]) {
    nodes.set(row.id, row)
    children.get(rowParent(row))?.push(row)
  }
  for (const entries of children.values()) entries.sort(siblingOrder)
  if (preceding) {
    const root = children.get(tree.rootId)!
    const keys = new Set(preceding)
    const slot = root.filter(entry => keys.has(entry.id)).length
    const link = { id: GLOBAL_LINK, groupId: tree.rootId, order: slot, label: '全局设置',
      moduleId: GLOBAL_LINK, instance: '', packageId: '' }
    nodes.set(link.id, link)
    root.splice(slot, 0, link)
  }
  const ancestors = (id: string) => {
    const result: string[] = []
    for (let row = nodes.get(id); row && rowParent(row); row = nodes.get(rowParent(row)))
      result.push(rowParent(row))
    return result
  }
  const dirtySubtree = (id: string, dirty: Set<string>) => {
    for (const item of dirty) if (item === id || ancestors(item).includes(id)) return true
    return false
  }
  function move(id: string, target: string, edge: Edge) {
    const source = nodes.get(id)
    if (target === GLOBAL_LINK && edge === 'inside') {
      if (!source || rowParent(source) === tree.rootId) return
      target = tree.rootId
    }
    const over = nodes.get(target)
    if (!source || !over || source.id === tree.rootId || source === over) return
    const groupId = edge === 'inside' ? target : rowParent(over)
    if ('moduleId' in source && (id === GLOBAL_LINK || rootSingleton(source.moduleId)) && groupId !== tree.rootId) return
    const siblings = children.get(groupId)
    if (!siblings || id === groupId || ancestors(groupId).includes(id)) return
    const rest = siblings.filter(row => row.id !== id)
    const index = edge === 'inside' ? rest.length :
      rest.indexOf(over) + (edge === 'after' ? 1 : 0)
    if (rowParent(source) === groupId && siblings.indexOf(source) === index) return
    return { type: 'move' as const, id, groupId, before: rest[index]?.id }
  }
  return { rootId: tree.rootId, revision: tree.revision, nodes, children, ancestors, dirtySubtree, move }
}
export type GroupOrder = ReturnType<typeof groupOrder>

export type NavMove = NonNullable<ReturnType<GroupOrder['move']>>
// Called when the drop target changes, never on every pointer event.
export function moveScopeHint(index: GroupOrder, move?: NavMove) {
  if (!move || move.id === GLOBAL_LINK) return ''
  const row = index.nodes.get(move.id)
  const target = index.nodes.get(move.groupId)
  if (!row || !target || rowParent(row) === move.groupId) return ''
  const name = '「' + target.label + '」'
  const path = [move.groupId, ...index.ancestors(move.groupId)]
  const paused = path.some(id => index.nodes.get(id)?.enabled === false)
  const count = (root: string) => {
    const ids = new Set([root])
    let total = 0
    for (const id of ids) for (const item of index.children.get(id) || []) {
      if ('parentId' in item) ids.add(item.id)
      else if (item.moduleId !== 'filter' && item.id !== GLOBAL_LINK) total++
    }
    return total
  }
  if ('moduleId' in row && row.moduleId === 'filter') {
    const before = rowParent(row)
    const affects = index.ancestors(move.groupId).includes(before) ? count(before) - count(move.groupId) :
      index.ancestors(before).includes(move.groupId) ? count(move.groupId) - count(before) : count(before) + count(move.groupId)
    return '过滤器移到' + name + (affects ? '，' + affects + ' 份配置的适用范围可能变化' : '')
  }
  const total = 'parentId' in row ? count(row.id) : 0
  const subject = 'parentId' in row ? total ? total + ' 份配置' : '此分组' : '此配置'
  return subject + (paused ? '移入' + name + '后暂停运行' : '将沿用' + name + '的范围')
}

export function previewMove(tree: GroupCatalog, move: NavMove): GroupCatalog {
  const index = groupOrder(tree)
  const source = index.nodes.get(move.id)
  const target = index.children.get(move.groupId)
  if (!source || !target || move.id === tree.rootId || move.id === move.groupId ||
      index.ancestors(move.groupId).includes(move.id)) throw Error('移动目标已变化')
  const siblings = target.filter(row => row.id !== move.id)
  const slot = move.before ? siblings.findIndex(row => row.id === move.before) : siblings.length
  if (slot < 0) throw Error('插入位置已变化')
  siblings.splice(slot, 0, source)
  const order = new Map(siblings.map((row, i) => [row.id, i]))
  const update = <T extends GroupEntry>(row: T): T => {
    if (!order.has(row.id)) return row
    const next = { ...row, order: order.get(row.id)! }
    if ('parentId' in next) {
      next.parentId = move.groupId
      if (move.groupId !== tree.rootId) delete next.sharedRoot
    } else next.groupId = move.groupId
    return next
  }
  return { ...tree, groups: tree.groups.map(update), instances: tree.instances.map(update) }
}

export function navigationMove(index: GroupOrder, move: ReturnType<GroupOrder['move']>) {
  if (!move) return
  const root = index.children.get(index.rootId)!
  const before = root.map(row => row.id)
  const after = before.filter(id => id !== move.id)
  if (move.groupId === index.rootId) {
    const slot = move.before ? after.indexOf(move.before) : after.length
    if (slot < 0) return
    after.splice(slot, 0, move.id)
  }
  const position = after.indexOf(GLOBAL_LINK)
  if (position < 0) return { change: move, preceding: undefined }
  const preceding = after.slice(0, position)
  const real = after.filter(id => id !== GLOBAL_LINK)
  const previous = before.filter(id => id !== GLOBAL_LINK)
  const local = move.id === GLOBAL_LINK || (move.groupId === index.rootId &&
    real.length === previous.length && real.every((id, i) => id === previous[i]))
  const change = local ? undefined : move.before === GLOBAL_LINK
    ? { ...move, before: after[position + 1] } : move
  return { change, preceding }
}

export function dragPlacement(index: GroupOrder, source: string, over: string, ratio: number, armed: boolean) {
  const item = index.nodes.get(source)
  if (!item || !index.nodes.has(over)) return
  if (armed && hitEdge(index, over, ratio) === 'inside') return { target: over, edge: 'inside' as const }
  const parent = rowParent(item)
  const target = [over, ...index.ancestors(over)].find(key => rowParent(index.nodes.get(key)) === parent)
  if (!target || target === source) return
  return { target, edge: target === over && ratio < .5 ? 'before' as const : 'after' as const }
}

export function edgeVelocity(y: number, top: number, bottom: number) {
  const band = Math.min(76, (bottom - top) / 4)
  if (band <= 0) return 0
  const distance = y < top + band ? y - top - band : Math.max(0, y - bottom + band)
  if (!distance) return 0
  return Math.sign(distance) * (65 + 740 * Math.min(1, Math.abs(distance) / band) ** 2)
}

export function hitEdge(index: GroupOrder, target: string, ratio: number): Edge {
  if (target === index.rootId) return 'inside'
  if ((target === GLOBAL_LINK || index.children.has(target)) && ratio >= .25 && ratio <= .75) return 'inside'
  return ratio < .5 ? 'before' : 'after'
}
