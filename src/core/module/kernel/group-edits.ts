import type { CloneDefinition, CloneRequest } from '../../config/canvas/clone.ts'
import { groupState, groupChanges, checkDirtyDependencies } from './groups.ts'
import { editTree, type TreeEdit } from '../../config/canvas/edit.ts'
import { type CanvasTree } from '../../config/canvas/tree.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { rootSingleton } from '../../config/canvas/placement.ts'
import { isSchema, schemaToSettings } from '../../config/shape/schema.ts'
import type { SettingsField } from '../../config/shape/schema.ts'
import { canRunWithSettings } from './settings.ts'
import { isObj } from '../../config/state/shared.ts'
import type { ModuleKernel } from './module-state.ts'
import type { ModuleBindings } from './module-bindings.ts'
import type { ModuleLifecycle } from './module-lifecycle.ts'
import type { ModuleQueue } from './module-queue.ts'

export function createModuleEdits(
  kernel: ModuleKernel,
  bindings: ModuleBindings,
  lifecycle: ModuleLifecycle,
  queue: ModuleQueue,
) {
  const {
    readGroups, writeGroups, insertInstance, copyGroup, builtinDefs, devDir, definitions, live, errors,
    runtime, bumpNavigation, userSeen, instanceSeen, report, scopes, coreModules, moving, modCfg,
    installed, installedDefinition, instancesOf, hasModule, probes,
  } = kernel
  const { status } = bindings
  const { disableAfterFailure, stop } = lifecycle
  const { scheduleSync } = queue

  function prepareChange(keys: Iterable<string>) {
    for (const key of keys) {
      stop(key, { quiet: true })
      if (!key.includes('@') && !hasModule(key)) userSeen.delete(key)
      instanceSeen.delete(key)
    }
  }

  async function applyGroups(next: ReturnType<typeof groupState>, prepared = new Set<string>()) {
    const changes = groupChanges(runtime.groups, next)
    prepareChange([...changes.keys()].filter(key => !prepared.has(key)))
    runtime.groups = next
    runtime.selectPolicy = undefined
    scopes.prune()
    const affected = new Set([...changes.keys(), ...prepared])
    const ids = new Set<string>()
    const operation = Symbol()
    for (const key of affected) {
      const item = next.placement.get(key)
      if (!item) continue
      ids.add(item.id)
      if (!runtime.groups.blocked.has(key)) moving.set(key, operation)
      else moving.delete(key)
    }
    bumpNavigation()
    if (!ids.size) return
    try {
      await scheduleSync(ids)
      for (const key of affected) {
        if (runtime.disposed || moving.get(key) !== operation || live.has(key)) continue
        const error = errors.get(key)
        if (!error?.service?.readyWhenPresent) continue
        const [id, instance] = key.split('@')
        disableAfterFailure(key, id, instance)
      }
    } finally {
      for (const key of affected) if (moving.get(key) === operation) moving.delete(key)
    }
  }

  function refreshGroups() {
    return applyGroups(groupState(readGroups?.()))
  }

  async function changeGroup(change: Exclude<TreeEdit, { type: 'disable' }>, revision: number, dirty?: ReadonlySet<string>) {
    if (runtime.disposed || !readGroups || !writeGroups) throw Error('分组管理不可用')
    if (!['add', 'move', 'moves', 'update', 'remove'].includes(change.type)) throw Error('无效的分组操作')
    const tree = readGroups()
    if (revision !== tree.revision) throw Error('分组已更新，请刷新后再操作')
    const current = groupState(tree)
    const target = groupState(editTree(tree, change, dirty))
    const changes = groupChanges(current, target)
    checkDirtyDependencies(changes, current, target, live, key => scopes.get(key).services, dirty)
    const prepared = new Set(changes.keys())
    prepareChange(prepared)
    let saved: CanvasTree
    try {
      saved = writeGroups(change, revision, dirty)
    } catch (error) {
      await applyGroups(groupState(readGroups()), prepared)
      throw error
    }
    await applyGroups(groupState(saved), prepared)
    return readGroups()
  }

  async function reloadBranch(id: string, revision: number, dirty: ReadonlySet<string>) {
    if (runtime.disposed || !readGroups) throw Error('分组管理不可用')
    const tree = readGroups()
    if (revision !== tree.revision) throw Error('分组已更新，请刷新后再操作')
    if (id === tree.rootId) throw Error('禁止重载根分组')
    const state = groupState(tree)
    const batch = new Map([...state.placement].filter(([key, row]) =>
      (row.uuid === id || row.folders.includes(id)) && live.has(key) && !state.blocked.has(key)))
    if (!batch.size) throw Error('当前没有正在运行的实例')
    for (const row of batch.values())
      if (coreModules.has(row.id)) throw Error('不能重载此内核功能')
    checkDirtyDependencies(batch, state, state, live, key => scopes.get(key).services, dirty)
    const keys = new Set(batch.keys())
    prepareChange(keys)
    await applyGroups(state, keys)
    const failed = [...keys].filter(key => !live.has(key))
    if (failed.length) throw Error('重载后未启动的实例：' + failed.join('、'))
  }

  function isReusable(id: string) {
    if (rootSingleton(id)) return false
    const def = live.get(id)?.def ?? definitions.get(id) ?? installedDefinition(id, installed.get(id))
    return def.reusable === true
  }

  async function addGroupInstance(moduleId: string, groupId: string, revision: number) {
    if (runtime.disposed || !readGroups || !insertInstance) throw Error('分组管理不可用')
    if ((!builtinDefs.has(moduleId) && !installed.has(moduleId)) || modCfg(moduleId).removed ||
        coreModules.has(moduleId) || moduleId === 'gallery' ||
        (rootSingleton(moduleId) && readGroups().rootId !== groupId))
      throw Error('此插件不可添加')
    const adapter = moduleId !== sandboxAdapterId && installedDefinition(moduleId, installed.get(moduleId)).kind === 'adapter'
    const wasInternal = !modCfg(moduleId).configured && live.has(moduleId)
    const preserveRunningChat = moduleId === 'chat' && wasInternal && groupId === readGroups().rootId
    const uuid = insertInstance({ moduleId, groupId, revision, adapter, preserveRunningChat }, isReusable)
    if (wasInternal) stop(moduleId, { quiet: true })
    runtime.groups = groupState(readGroups())
    runtime.selectPolicy = undefined
    bumpNavigation()
    if (wasInternal || moduleId === 'llm' || moduleId === 'persona')
      await scheduleSync(new Set([moduleId]))
    return uuid
  }

  function cloneGroup(request: CloneRequest) {
    if (runtime.disposed || !readGroups || !copyGroup) throw Error('分组管理不可用')
    const catalog = new Map<string, CloneDefinition>()
    for (const { moduleId: id } of readGroups().instances) {
      if (catalog.has(id)) continue
      const def = live.get(id)?.def ?? definitions.get(id) ?? installedDefinition(id, installed.get(id))
      catalog.set(id, {
        reusable: !rootSingleton(id) && def.reusable === true,
        adapter: def.kind === 'adapter',
        fields: isSchema(def.config) ? schemaToSettings(def.config) :
          (def.settings ?? []).filter((item): item is SettingsField => !!item.key && !!item.type),
      })
    }
    const result = copyGroup(request, catalog)
    if (result.groupId || result.created) {
      runtime.groups = groupState(readGroups())
      bumpNavigation()
    }
    return result
  }

  async function reload(id) {
    const base = id.split('@')[0]
    await scheduleSync(new Set([base]), [id])
    return status().find((m) => m.id === base) || null
  }

  async function reloadOnConfigChange(
    beforeExt: Record<string, unknown> = {},
    nextExt: Record<string, unknown> = {},
    force: readonly string[] = [],
  ) {
    const affected = new Set<string>()
    const resets: string[] = []
    const began = Date.now()
    const ids = new Set([...force, ...Object.keys(beforeExt), ...Object.keys(nextExt)])
    for (const id of ids) {
      const changed = JSON.stringify((beforeExt || {})[id]) !== JSON.stringify((nextExt || {})[id])
      if (!changed && !force.includes(id)) continue

      const withoutInstances = (value) => {
        const { instances, ...base } = isObj(value) ? value : {}
        return base
      }
      if (
        !force.includes(id) &&
        (modCfg(id).baseDisabled ||
          modCfg(id).baseEnabled === false ||
          JSON.stringify(withoutInstances(beforeExt[id])) ===
            JSON.stringify(withoutInstances(nextExt[id])))
      ) {
        affected.add(id)
        continue
      }
      const runningInstance = [...live.values()].some(
        (rec) => rec.moduleId === id && rec.key !== id,
      )
      if (runningInstance || instancesOf(id).length) {
        affected.add(id)
        resets.push(id)
        continue
      }
      const previous = beforeExt[id]
      const next = nextExt[id]
      const registrationChanged =
        (isObj(previous) ? previous.registerCommands : undefined) !==
        (isObj(next) ? next.registerCommands : undefined)
      const running = live.get(id)?.def
      const def = running ?? definitions.get(id) ?? builtinDefs.get(id)
      if (
        !force.includes(id) &&
        !registrationChanged &&
        !errors.get(id)?.invalidConfig &&
        !errors.get(id)?.adapter &&
        running?.kind !== 'adapter' &&
        def?.reloadOnConfig !== true &&
        !live.get(id)?.chatDefaults &&
        (!running || canRunWithSettings(running, isObj(next) ? next : {}))
      ) {
        if (devDir && running) report(id, `插件 ${id} 配置热更新`, [`ext.${id}`], began)
        continue
      }
      affected.add(id)
      resets.push(id)
    }
    if (affected.size) {
      await scheduleSync(affected, resets)
      for (const id of affected)
        report(id, `插件 ${id} 配置更新`, [`ext.${id}`], began, errors.has(id))
    }
    probes.refresh()
  }

  return {
    refreshGroups, changeGroup, reloadBranch, isReusable, addGroupInstance, cloneGroup, reload,
    reloadOnConfigChange,
  }
}
