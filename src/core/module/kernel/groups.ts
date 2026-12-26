import { indexTree, type CanvasTree } from '../../config/canvas/tree.ts'
import { instanceKey, type ModuleRecord } from '../loader.ts'
import { dependencyEntries } from '../dependency-declaration.ts'
import type { ServiceRegistry } from '../../service/registry.ts'

type Placement = { id: string; uuid: string; order: number; path: string; folders: string[]; ancestors: string[] }
export function groupState(tree?: CanvasTree) {
  const placement = new Map<string, Placement>()
  const blocked = new Set<string>()
  const branches = new Map<string, string[]>()
  if (tree) {
    const { active, groups, children } = indexTree(tree)
    for (const [id, items] of children) {
      if (groups.get(id)?.sharedRoot) continue
      const branch: string[] = []
      for (const node of items) {
        if (!('parentId' in node) || !active.has(node.id)) continue
        if (node.sharedRoot) {
          for (const child of children.get(node.id)!)
            if ('parentId' in child && active.has(child.id)) branch.push(child.id)
        } else branch.push(node.id)
      }
      branches.set(id === tree.rootId ? '' : id, branch)
    }
    for (const row of tree.instances) {
      const key = row.instance ? instanceKey(row.moduleId, row.instance) : row.moduleId
      const path = [row.id]
      for (let group = groups.get(row.groupId); group; group = groups.get(group.parentId!))
        path.push(group.id)
      const folders = path.slice(1, -1).reverse()
      const ancestors = folders.filter(id => !groups.get(id)?.sharedRoot)
      placement.set(key, { id: row.moduleId, uuid: row.id, order: row.order, path: path.join('/'), folders, ancestors })
      if (!active.has(row.id)) blocked.add(key)
    }
  }
  const filters = new Map([...placement].filter(([, row]) => row.id === 'filter'))
  const identities = new Set([...placement.values()].map(row => row.uuid))
  return { placement, blocked, filters, identities, branches }
}

type State = ReturnType<typeof groupState>

export function groupChanges(previous: State, next: State) {
  const changes = new Map<string, Placement>()
  for (const [key, item] of next.placement) {
    const old = previous.placement.get(key)
    if ((old && old.path !== item.path) || previous.blocked.has(key) !== next.blocked.has(key))
      changes.set(key, item)
  }
  return changes
}

export function checkDirtyDependencies(
  changes: ReadonlyMap<string, Placement>,
  state: State,
  target: State,
  live: ReadonlyMap<string, ModuleRecord>,
  registry: (key: string) => Pick<ServiceRegistry, 'provider' | 'names'>,
  dirty?: ReadonlySet<string>,
) {
  if (!dirty?.size || !changes.size) return
  const affected = new Set([...changes.keys()].filter(key => live.has(key)))
  const incoming = new Map<string, string[][]>()
  for (const key of affected) {
    if (target.blocked.has(key)) continue
    const service = registry(key)
    for (const name of service.names()) {
      if (service.provider(name) !== key) continue
      if (!incoming.has(name)) incoming.set(name, [])
      incoming.get(name)!.push(changes.get(key)!.ancestors)
    }
  }
  const dependents = new Map<string, Set<string>>()
  for (const [key, rec] of live) {
    for (const [name, meta] of dependencyEntries(rec.def.inject)) {
      const provider = meta.required && registry(key).provider(name)
      if (!provider) continue
      const path = target.placement.get(key)?.ancestors ?? []
      const depth = state.placement.get(provider)?.ancestors.length ?? 0
      if (incoming.get(name)?.some(branch => branch.length > depth &&
          branch.every((group, i) => group === path[i]))) affected.add(key)
      if (!dependents.has(provider)) dependents.set(provider, new Set())
      dependents.get(provider)!.add(key)
    }
  }
  for (const key of affected) {
    const uuid = state.placement.get(key)?.uuid
    if (uuid && dirty.has(uuid)) throw Error('请先处理未保存的配置：' + uuid)
    for (const child of dependents.get(key) ?? []) affected.add(child)
  }
}

export function nearestChat(state: State, owner?: string) {
  const path = owner ? state.placement.get(owner)?.ancestors ?? [] : []
  let best: { key: string; row: Placement } | undefined
  for (const [key, row] of state.placement) {
    if (row.id !== 'chat' || !row.ancestors.every((group, i) => group === path[i])) continue
    if (!best || row.ancestors.length > best.row.ancestors.length ||
      (row.ancestors.length === best.row.ancestors.length && row.order < best.row.order))
      best = { key, row }
  }
  return best?.key
}
