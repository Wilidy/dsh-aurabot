import type { CanvasGroup, CanvasInstance, CanvasTree } from './types.ts'
export type { CanvasGroup, CanvasInstance, CanvasTree } from './types.ts'
import { randomUUID } from 'node:crypto'
import { pluginPackage } from '../../store/plugin-package.ts'
import { appendOrder, rootSingleton, siblingOrder } from './placement.ts'

import { UUID } from '../shape/targets.ts'
export { UUID }

type Node = CanvasGroup | CanvasInstance
type Mapping = { id: string; uuid: string; instance?: string }

export const packageName = (id: string) => pluginPackage(id.toLowerCase())

export function emptyTree(): CanvasTree {
  const rootId = randomUUID()
  return {
    format: 1,
    rootId,
    revision: 0,
    groups: [{ id: rootId, label: '全局设置', parentId: null, enabled: true, order: 0 }],
    packages: [],
    instances: [],
  }
}

export function indexTree(tree: CanvasTree) {
  return buildIndex(tree, false)
}

function buildIndex(tree: CanvasTree, legacy: boolean) {
  if (tree.format !== 1 || !Number.isSafeInteger(tree.revision) || tree.revision < 0 ||
      !Array.isArray(tree.groups) || !Array.isArray(tree.packages) || !Array.isArray(tree.instances))
    throw Error('分组配置格式无效')
  const ids = new Set<string>()
  const groups = new Map<string, CanvasGroup>()
  const packages = new Map<string, string>()
  const byName = new Map<string, string>()
  const nodes = new Map<string, Node>()
  const children = new Map<string, Node[]>()
  const byPackage = new Map<string, CanvasInstance[]>()
  const claim = (id: string) => {
    if (typeof id !== 'string' || !UUID.test(id) || ids.has(id)) throw Error('UUID 无效或重复')
    ids.add(id)
  }
  for (const pkg of tree.packages) {
    claim(pkg.id)
    if (pkg.name !== packageName(pkg.name) || byName.has(pkg.name))
      throw Error('规范包名无效或重复：' + pkg.name)
    packages.set(pkg.id, pkg.name)
    byName.set(pkg.name, pkg.id)
    byPackage.set(pkg.id, [])
  }
  for (const group of tree.groups) {
    claim(group.id)
    if (group.sharedRoot !== undefined && (group.sharedRoot !== true || group.parentId !== tree.rootId))
      throw Error('共享全局服务的分组必须位于根目录')
    if (typeof group.enabled !== 'boolean' || typeof group.label !== 'string' ||
        !group.label.trim() || 'packageId' in group || 'groupId' in group)
      throw Error('分组属性无效')
    groups.set(group.id, group)
    children.set(group.id, [])
    nodes.set(group.id, group)
  }
  const root = groups.get(tree.rootId)
  if (!root?.enabled || root.parentId !== null || root.order !== 0)
    throw Error('根分组必须存在且保持启用，不能移动')
  for (const instance of tree.instances) {
    const name = packages.get(instance.packageId)
    if (rootSingleton(name)) {
      if (instance.groupId !== root.id && (name === packageName('hook') || !legacy))
        throw Error((name === packageName('hook') ? 'Hook' : name) + ' 固定在根分组')
      if (byPackage.get(instance.packageId)?.length) throw Error(name + ' 只能创建一份配置')
    }
    if (instance.enabled !== undefined && typeof instance.enabled !== 'boolean' ||
        instance.label !== undefined && typeof instance.label !== 'string')
      throw Error('实例开关或名称无效')
    claim(instance.id)
    if (!packages.has(instance.packageId) || 'parentId' in instance)
      throw Error('插件实例缺少有效包映射')
    byPackage.get(instance.packageId)!.push(instance)
    nodes.set(instance.id, instance)
  }
  for (const node of nodes.values()) {
    if (node === root) continue
    if (!Number.isSafeInteger(node.order) || node.order < 0) throw Error('分组排序无效')
    const siblings = children.get('parentId' in node ? node.parentId : node.groupId)
    if (!siblings) throw Error('找不到所属分组')
    siblings.push(node)
  }
  const active = new Set<string>()
  const queue: Node[] = [root]
  for (const node of queue) {
    const parent = 'parentId' in node ? node.parentId : node.groupId
    if ((!parent || active.has(parent)) && (!('parentId' in node) || node.enabled))
      active.add(node.id)
    const items = children.get(node.id)
    if (!items) continue
    items.sort(siblingOrder)
    for (const item of items) queue.push(item)
  }
  if (queue.length !== nodes.size) throw Error('分组不能循环嵌套')
  return { groups, nodes, children, packages, byName, byPackage, active }
}

export type ReusablePolicy = (id: string) => boolean | undefined

export function checkReuse(entries: Mapping[], reusable: ReusablePolicy) {
  const seen = new Map<string, string>()
  for (const { id } of entries) {
    const name = packageName(id)
    const previous = seen.get(name)
    if (previous && (rootSingleton(name) || reusable(previous) !== true || reusable(id) !== true))
      throw Error('插件 ' + name + ' 不支持多份配置')
    seen.set(name, id)
  }
}

export function upgradeRootPlacement(tree: CanvasTree) {
  if (!Array.isArray(tree?.packages) || !Array.isArray(tree.instances)) return false
  const restricted = new Set(tree.packages.filter(pkg => rootSingleton(pkg.name)).map(pkg => pkg.id))
  if (!tree.instances.some(row => row.groupId !== tree.rootId && restricted.has(row.packageId))) return false
  const { children, active } = buildIndex(tree, true)
  let order = appendOrder(children.get(tree.rootId)!)
  const pending = [...children.get(tree.rootId)!].reverse()
  while (pending.length) {
    const row = pending.pop()!
    if ('parentId' in row) {
      const nested = children.get(row.id)!
      for (let i = nested.length - 1; i >= 0; i--) pending.push(nested[i])
    } else if (row.groupId !== tree.rootId && restricted.has(row.packageId)) {
      if (!active.has(row.id)) row.enabled = false
      row.groupId = tree.rootId
      row.order = order++
    }
  }
  indexTree(tree)
  return true
}

export function checkBindings(tree: CanvasTree, entries: Mapping[], legacy = false) {
  const index = buildIndex(tree, legacy)
  if (entries.length !== tree.instances.length) throw Error('插件实例映射数量不符')
  for (const entry of entries) {
    const node = index.nodes.get(entry.uuid)
    if (!node || !('packageId' in node) || index.packages.get(node.packageId) !== packageName(entry.id) ||
        (node.moduleId !== undefined && (node.moduleId !== entry.id || node.instance !== (entry.instance ?? ''))))
      throw Error('插件实例与分组映射不符：' + entry.uuid)
  }
  return index
}

export function bindInstances(tree: CanvasTree, entries: Mapping[]): CanvasTree {
  const index = indexTree(tree)
  const packages = [...tree.packages]
  const used = new Set<string>()
  let order = appendOrder(index.children.get(tree.rootId)!)
  const instances = entries.map(({ id, uuid, instance = '' }) => {
    const name = packageName(id)
    let packageId = index.byName.get(name)
    if (!packageId) {
      packageId = randomUUID()
      index.byName.set(name, packageId)
      packages.push({ id: packageId, name })
    }
    used.add(packageId)
    const binding = { id: uuid, moduleId: id, instance, packageId }
    const existing = index.nodes.get(uuid)
    if (existing && 'packageId' in existing) return { ...existing, ...binding }
    return { ...binding, groupId: tree.rootId, order: order++ }
  })
  const next = { ...tree, instances, packages: packages.filter(pkg => used.has(pkg.id)) }
  checkBindings(next, entries)
  return next
}
