import { compileCondition } from '../shape/condition.ts'
import {
  planClone,
  copySettings,
  copyVoiceSettings,
  type CloneDefinition,
  type CloneRequest,
} from '../canvas/clone.ts'
import { parse } from './disk.ts'
import type { AddInstance } from '../canvas/types.ts'
import { appendOrder, siblingOrder } from '../canvas/placement.ts'
import {
  bindInstances,
  indexTree,
  checkBindings,
  checkReuse,
  upgradeRootPlacement,
  type CanvasTree,
  type ReusablePolicy,
} from '../canvas/tree.ts'
import { splitRecord } from '../canvas/record.ts'
import { editTree, type TreeEdit } from '../canvas/edit.ts'
import { loadTree, planTree } from '../canvas/storage.ts'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { migrateSandbox } from './sandbox.ts'
import { legacyOneBot, oneBotModule } from './onebot.ts'
import { migrateOneBot } from './migrate-onebot.ts'
import { frameworkDefaults, instanceSections, sectionsByPlugin, visiblePluginDefaults } from '../plugin-sections.ts'
import {
  type Parts,
  migrateLocalPath,
  split,
  combine,
  type Entry,
  keyOf,
  checked,
  transaction,
} from './settings-transaction.ts'

function delta(old: Parts, next: Parts) {
  const changes = Object.create(null)
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (!isDeepStrictEqual(old[key], next[key])) changes[key] = next[key] ?? null
  }
  return changes
}
function treeSnapshot(change?: TreeEdit, revision?: number, dirty?: ReadonlySet<string>) {
  return transaction((dir, apply, _read, mapping) => {
    const entries = mapping()
    const stored = loadTree(dir, entries)
    if (stored && !change) return { tree: stored, entries }
    const current = stored ?? planTree(dir, entries, entries)
    if (change && revision !== current.revision) throw Error('分组已更新，请刷新后再操作')
    const next = change ? editTree(current, change, dirty) : current
    apply({}, [], [], next)
    return { tree: loadTree(dir, entries)!, entries }
  })
}

export function canvasTree(change?: TreeEdit, revision?: number, dirty?: ReadonlySet<string>): CanvasTree {
  return treeSnapshot(change, revision, dirty).tree
}

export function addCanvasInstance(request: AddInstance, reusable: ReusablePolicy) {
  return transaction((dir, apply, read, mapping) => {
    const entries = mapping()
    const current = loadTree(dir, entries)
    if (!current || request.revision !== current.revision) throw Error('分组已更新，请刷新后再操作')
    const children = indexTree(current).children.get(request.groupId)
    if (!children) throw Error('找不到目标分组')
    const id = request.moduleId
    const key = 'plugin-' + encodeURIComponent(id)
    const stored = read()
    const existing = stored[key]
    const uuid = randomUUID()
    const instance = existing ? uuid : ''
    const entry = { id, uuid, instance }
    const tree = bindInstances(current, [...entries, entry])
    const row = tree.instances.find(item => item.id === uuid)!
    row.groupId = request.groupId
    row.order = appendOrder(children)
    const enabled = !existing && id === 'chat' && request.groupId === current.rootId && request.preserveRunningChat === true
    row.enabled = enabled
    const part = existing ?? { id, state: { enabled }, settings: {}, sections: {} }
    if (existing) {
      const settings = part.settings ??= {}
      const rows = settings.instances ??= []
      if (!Array.isArray(rows)) throw Error('实例配置格式无效')
      rows.push({ id: instance, enabled: false, detached: true, config: {} })
    }
    if (request.adapter) {
      const state = part.state ??= {}
      if (!existing) state.baseEnabled = false
      state.instanceBotIds = [...new Set([...(state.instanceBotIds ?? []), instance ? id + '@' + instance : id])]
    }
    const changes: Parts = { [key]: part }
    if (!existing && stored.global) {
      for (const field of instanceSections(id, stored.global.canvasInitialized)) {
        if (!Object.hasOwn(stored.global, field)) continue
        changes.global ??= { ...stored.global }
        part.sections[field] = changes.global[field]
        delete changes.global[field]
      }
    }
    apply(changes, [entry], [], tree)
    return { uuid, raw: combine(read()) }
  }, reusable)
}

export function cloneCanvasGroup(request: CloneRequest, catalog: ReadonlyMap<string, CloneDefinition>) {
  return transaction((dir, apply, read, mapping) => {
    const entries = mapping()
    const current = loadTree(dir, entries)
    if (!current) throw Error('找不到分组配置')
    const { tree, ids, copies, summary } = planClone(current, request, catalog)
    if (request.preview) return { summary }
    const stored = read()
    const changes: Parts = Object.create(null)
    const preferred: Entry[] = []
    for (const { source, copy } of copies) {
      const id = source.moduleId
      const key = 'plugin-' + encodeURIComponent(id)
      const part = changes[key] ??= structuredClone(stored[key])
      const settings = part.settings ??= {}
      const rows = settings.instances ??= []
      if (!Array.isArray(rows)) throw Error('实例配置格式无效：' + id)
      rows.push({
        id: copy.id,
        label: copy.label,
        enabled: false,
        detached: true,
        config: id === 'voice'
          ? copyVoiceSettings(part.sections?.voice ?? {}, stored[key].settings ?? {}, source.instance)
          : copySettings(stored[key].settings ?? {}, source.instance, catalog.get(id)!.fields, ids, id === 'filter'),
      })
      if (catalog.get(id)!.adapter) {
        const state = part.state ??= {}
        const botId = id + '@' + copy.id
        state.instanceBotIds = [...(state.instanceBotIds ?? []), botId]
        const oldKey = source.instance ? id + '@' + source.instance : id
        for (const field of ['adapterRanges', 'adapterChat']) {
          const value = stored.global?.[field]?.[oldKey]
          if (!value) continue
          const global = changes.global ??= structuredClone(stored.global)
          global[field][botId] = structuredClone(value)
        }
      }
      preferred.push({ id, instance: copy.id, uuid: copy.id })
    }
    apply(changes, preferred, [], tree)
    if (!request.single) summary.groupId = ids.get(request.id)
    summary.revision++
    return { summary, raw: combine(read()) }
  }, id => catalog.get(id)?.reusable)
}

export function canvasCatalog() {
  const { tree, entries } = treeSnapshot()
  const binding = new Map(entries.map(row => [row.uuid, row]))
  return {
    rootId: tree.rootId,
    revision: tree.revision,
    groups: tree.groups.map(({ id, parentId, label, enabled, order, sharedRoot }) =>
      ({ id, parentId, label, enabled, order, ...(sharedRoot && { sharedRoot }) })),
    packages: tree.packages.map(({ id, name }) => ({ id, name })),
    instances: [...tree.instances].sort(siblingOrder).map(({ id, groupId, packageId, order, enabled, label }) => {
      const row = binding.get(id)!
      return { id, groupId, packageId, order, enabled, label, moduleId: row.id, instance: row.instance }
    }),
  }
}

export function validateCanvasBackup(saved: Parts, reusable?: ReusablePolicy) {
  const { $canvas, $pluginInstances, ...config } = saved
  const entries = checked($pluginInstances)
  const members = [...entries.values()]
  const { nodes, active } = checkBindings($canvas, members, true)
  if (reusable) checkReuse(members, id => reusable(id) ?? true)
  const known = new Set(members.map(entry => entry.uuid))
  const verify = (id: string, instance: string, value: Parts) => {
    const key = keyOf(id, instance)
    const entry = entries.get(key)
    if (!entry) throw Error('备份配置缺少实例映射：' + key)
    entries.delete(key)
    const node = nodes.get(entry.uuid)!
    const { switches } = splitRecord(value, instance)
    if (node.enabled !== switches.enabled || node.label !== switches.label)
      throw Error('备份与实例开关或名称不一致：' + entry.uuid)
    if (id !== 'filter' || !active.has(entry.uuid)) return
    const master = config.modules?.filter
    if (!master?.enabled || master.removed) return
    if (instance ? value.enabled === false : master.baseDisabled || master.baseEnabled === false) return
    compileCondition(instance ? value.config?.rule : value.settings?.rule, known)
  }
  for (const [name, value] of Object.entries(split(config))) {
    if (name === 'global') continue
    if (!value.state?.copiesOnly) verify(value.id, '', value)
    const rows = value.settings?.instances
    if (!Array.isArray(rows)) continue
    const seen = new Set<string>()
    for (const item of rows) {
      const key = item?.id ?? item?.name
      if (typeof key !== 'string' || !key || seen.has(key)) {
        if (value.id === 'filter') throw Error('过滤器实例标识缺失或重复')
        continue
      }
      seen.add(key)
      verify(value.id, key, item)
    }
  }
  if (entries.size) throw Error('备份中缺少插件实例配置')
  return members
}

export function backupSettings() {
  readSettings()
  return transaction((dir, apply, read, mapping) => {
    const entries = mapping()
    const stored = loadTree(dir, entries)
    const tree = stored ?? planTree(dir, entries, entries)
    if (!stored) apply({}, [], [], tree)
    return { ...combine(read()), $pluginInstances: entries, $canvas: tree }
  })
}
export function readSettings(
  reusable?: ReusablePolicy,
  defaults?: (raw: Parts) => ReadonlyMap<string, boolean>,
) {
  return transaction((dir, apply, read, mapping) => {
    let parts = read()
    const legacy = join(dir, 'import.json')
    if (existsSync(legacy)) {
      const { $pluginInstances = [], $canvas, ...config } = JSON.parse(
        JSON.stringify(parse(legacy)),
        migrateLocalPath,
      )
      const next = split(config)
      if ($canvas) {
        const members = validateCanvasBackup({ ...config, $pluginInstances, $canvas }, reusable)
        if (upgradeRootPlacement($canvas)) {
          const bindings = new Map(members.map(row => [row.uuid, row]))
          for (const row of $canvas.instances) {
            if (row.enabled !== false) continue
            const binding = bindings.get(row.id)!
            const part = next['plugin-' + encodeURIComponent(binding.id)]
            if (binding.instance) {
              const copy = part.settings.instances.find(item => (item.id ?? item.name) === binding.instance)
              copy.enabled = false
            } else {
              const state = part.state ??= {}
              if (typeof state.baseEnabled === 'boolean') state.baseEnabled = false
              else state.enabled = false
            }
          }
        }
        apply({ ...delta(parts, next), ...next }, $pluginInstances, [], $canvas)
      } else apply(delta(parts, next), $pluginInstances)
      unlinkSync(legacy)
      parts = next
    }
    const hasOneBot = Object.hasOwn(parts, 'plugin-' + legacyOneBot)

    let config = combine(hasOneBot ? structuredClone(parts) : parts)
    const rename = new Map<string, string>()
    if (hasOneBot && migrateOneBot(config)) rename.set(legacyOneBot, oneBotModule)
    if (migrateSandbox(config)) rename.set('sandbox', sandboxAdapterId)
    const migrateSections = config.canvasInitialized && ['llm', 'persona', 'chat'].some(id =>
      Object.keys(parts['plugin-' + id]?.sections ?? {}).some(key => !instanceSections(id, true).includes(key)))
    if (rename.size || migrateSections) {
      const renamed = mapping()
        .filter((entry) => rename.has(entry.id) &&
          (entry.id !== legacyOneBot || config.modules[oneBotModule]?.legacyOneBotInstances))
        .map((entry) => ({ ...entry, id: rename.get(entry.id)! }))
      const next = split(config)
      apply(delta(parts, next), renamed)
      parts = next
      config = combine(parts)
    }
    if (defaults && (!config.canvasPluginPresetsV2 || !config.canvasPluginPresetsV3)) {
      const first = !config.canvasInitialized
      const initial = defaults(config)
      config.canvasInitialized = true
      if (!config.canvasPluginPresetsV3) {
        for (const id of visiblePluginDefaults) {
          if (!initial.has(id)) continue
          const state = config.modules[id] ??= { enabled: initial.get(id) }
          if (id === 'mood' && config.mood?.enabled === false) state.enabled = false
        }
        config.canvasPluginPresetsV3 = true
      }
      const upgrade = !config.canvasPluginPresetsV2
      config.canvasPluginPresetsV2 = true
      if (!first) {
        if (upgrade) {
          for (const id of ['autotelic', 'gif-to-grid', 'meme-wiki', 'video', 'song']) {
            if (initial.has(id) && !Object.hasOwn(config.modules, id) && !Object.hasOwn(config.ext, id))
              config.modules[id] = { enabled: initial.get(id) }
          }
        }
        apply(delta(parts, split(config)))
        return config
      }
      for (const id of Object.keys(sectionsByPlugin)) {
        if (!config.modules[id] && parts['plugin-' + encodeURIComponent(id)] &&
            !initial.has(id) && !frameworkDefaults.has(id)) config.modules[id] = { enabled: false }
      }
      for (const [id, enabled] of initial) {
        const state = config.modules[id]
        if (state?.removed || typeof state?.enabled === 'boolean') continue
        config.modules[id] = { ...state, enabled }
      }
      if (!config.ext.http && config.modules.http?.enabled)
        config.ext.http = { mode: 'direct', githubProxy: true }
      apply(delta(parts, split(config)))
    }
    return config
  })
}
function mergeChanges(previous: any, desired: any, stored: any, observed: any): any {
  if (isDeepStrictEqual(previous, desired)) return stored
  if (isDeepStrictEqual(stored, desired) || isDeepStrictEqual(stored, observed)) return desired
  const record = (value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
  if (record(stored) && record(desired) && record(previous)) {
    const result = { ...stored }
    for (const field of new Set([...Object.keys(previous), ...Object.keys(desired)])) {
      const merged = mergeChanges(previous[field], desired[field], stored[field], observed?.[field])
      if (merged === undefined) delete result[field]
      else result[field] = merged
    }
    return result
  }
  throw Error('配置已被其他进程修改，请刷新后再保存')
}

export function writeSettings(next: Parts, previous: Parts, observed: Parts = previous, reusable?: ReusablePolicy) {
  const target = split(JSON.parse(JSON.stringify(next)))
  const baseline = split(JSON.parse(JSON.stringify(previous)))
  const expected = observed === previous ? baseline : split(observed)
  return transaction((dir, apply, read) => {
    const stored = read()
    if (!Object.hasOwn(stored, 'global')) {
      apply(delta(stored, target))
      return combine(target)
    }
    const changes: Parts = Object.create(null)
    for (const key of Object.keys(delta(baseline, target))) {
      const value = mergeChanges(baseline[key], target[key], stored[key], expected[key])
      if (isDeepStrictEqual(stored[key], value)) continue
      changes[key] = value ?? null
      if (value === undefined) delete stored[key]
      else stored[key] = value
    }
    apply(changes)
    return combine(stored)
  }, reusable)
}
