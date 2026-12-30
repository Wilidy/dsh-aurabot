import { appendOrder, isGroupPlugin } from './placement.ts'
import { randomUUID } from 'node:crypto'
import { indexTree, type CanvasTree } from './tree.ts'

type Move = { type: 'move'; id: string; groupId: string; before?: string }
export type TreeEdit =
  | { type: 'add'; parentId: string; label: string }
  | { type: 'update'; id: string; label?: string; enabled?: boolean }
  | { type: 'disable'; id: string }
  | { type: 'remove'; id: string }
  | Move
  | { type: 'moves'; items: Move[] }
  | { type: 'moveInstances'; ids: string[]; groupId: string }

export function editTree(current: CanvasTree, change: TreeEdit, dirty?: ReadonlySet<string>): CanvasTree {
  if (change.type === 'moves') {
    if (!change.items.length || change.items.length > 32) throw Error('移动数量无效')
    return change.items.reduce((state, move) => editTree(state, move, dirty), current)
  }
  const next = structuredClone(current)
  const { nodes, children } = indexTree(next)
  if (change.type === 'moveInstances') {
    // One destination, one cloned tree, one commit. Drag batches can also move
    // groups relative to one another and therefore still run in sequence above.
    const destination = children.get(change.groupId)
    if (!destination) throw Error('找不到目标分组')
    if (!change.ids.length || change.ids.length > current.instances.length ||
        new Set(change.ids).size !== change.ids.length) throw Error('请选择不同的插件配置')
    let order = appendOrder(destination)
    for (const id of change.ids) {
      const row = nodes.get(id)
      if (!row || !('moduleId' in row) || row.groupId === change.groupId || !isGroupPlugin(row.moduleId))
        throw Error('只能移入其他分组的普通插件配置')
      if (dirty?.has(id)) throw Error('请先处理未保存的配置：' + id)
      row.groupId = change.groupId
      row.order = order++
    }
  } else if (change.type === 'add') {
    const items = children.get(change.parentId)
    if (!items) throw Error('找不到所属分组')
    next.groups.push({
      id: randomUUID(),
      parentId: change.parentId,
      enabled: true,
      label: change.label.trim(),
      order: appendOrder(items),
    })
  } else {
    if (change.id === current.rootId) throw Error('禁止修改根分组')
    const node = nodes.get(change.id)
    if (!node) throw Error('找不到分组或插件实例')
    if (dirty?.size && (change.type !== 'update' || change.enabled !== undefined)) {
      const affected = [node]
      for (const item of affected) {
        if (dirty.has(item.id)) throw Error('请先处理未保存的配置：' + item.id)
        for (const child of children.get(item.id) ?? []) affected.push(child)
      }
    }
    if (change.type === 'disable') {
      node.enabled = false
    } else if (change.type === 'move') {
      const destination = children.get(change.groupId)
      if (!destination) throw Error('找不到目标分组')
      if ('parentId' in node) {
        node.parentId = change.groupId
        if (change.groupId !== current.rootId) delete node.sharedRoot
      } else node.groupId = change.groupId
      const items = destination.filter(item => item.id !== node.id)
      const slot = change.before === undefined ? items.length :
        items.findIndex(item => item.id === change.before)
      if (slot < 0) throw Error('插入位置无效')
      items.splice(slot, 0, node)
      items.forEach((item, order) => { item.order = order })
    } else {
      if (!('parentId' in node)) throw Error('只能操作分组')
      if (change.type === 'remove') {
        if (children.get(node.id)!.length) throw Error('请先移出分组中的所有项目')
        next.groups = next.groups.filter(group => group.id !== node.id)
      } else if (change.type === 'update') {
        if (change.label !== undefined) node.label = change.label.trim()
        if (change.enabled !== undefined) node.enabled = change.enabled
      } else throw Error('无效的分组操作')
    }
  }
  indexTree(next)
  return next
}
