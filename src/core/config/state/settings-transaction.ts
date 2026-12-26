import { bindInstanceData, verifyInstanceOwner } from '../../store/instance-data.ts'
import { acquireStoreLock } from '../../store/sqlite-lock.ts'
import { regularFile, parse, atomic, child } from './disk.ts'
import {
  packageName,
  UUID,
  checkBindings,
  checkReuse,
  upgradeRootPlacement,
  type CanvasTree,
  type ReusablePolicy,
} from '../canvas/tree.ts'
import { joinRecord, splitRecord } from '../canvas/record.ts'
import { loadTree, persistTree, planTree } from '../canvas/storage.ts'
import { existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { join, isAbsolute, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { InvalidPluginPackage, pluginPackage } from '../../store/plugin-package.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { legacyOneBot, oneBotModule } from './onebot.ts'
import { instanceSections, sectionsByPlugin } from '../plugin-sections.ts'
import { layoutPath, organized, storageRoot } from '../../store/layout.ts'

export type Parts = Record<string, any>
export function migrateLocalPath(_key: string, value: unknown) {
  if (typeof value !== 'string' || !isAbsolute(value)) return value
  const path = relative(storageRoot(), value)
  if (isAbsolute(path)) return value
  const rel = path.split(sep)
  if (rel[0] === 'data' && rel[1] === 'plugins' && rel[2])
    return join(storageRoot(), layoutPath(['modules-data', ...rel.slice(2)].join('/')))
  if (
    !rel[0] ||
    rel[0] === '..' ||
    isAbsolute(rel[0]) ||
    ['logs', 'config', 'mappings', 'data'].includes(rel[0])
  )
    return value
  return join(storageRoot(), layoutPath(rel.join('/')))
}
function copiesPart(id: string, instances: Parts[], managed: string[] = []) {
  const botIds = instances.map(row => id + '@' + (row.id ?? row.name)).filter(key => managed.includes(key))
  return {
    id,
    state: { enabled: instances.some(row => row.enabled !== false), baseDisabled: true,
      baseEnabled: false, copiesOnly: true, ...(botIds.length && { instanceBotIds: botIds }) },
    settings: { instances },
    sections: {},
  }
}
export function split(cfg: Parts): Parts {
  const { ext = {}, modules = {}, ...global } = cfg
  delete global.botOverrides
  delete global.runtimeProfiles
  const parts: Parts = Object.create(null)
  parts.global = global
  for (const id of new Set([
    ...Object.keys(ext),
    ...Object.keys(modules),
    ...Object.keys(sectionsByPlugin),
  ])) {
    if (cfg.canvasInitialized && !Object.hasOwn(modules, id) && !Object.hasOwn(ext, id)) continue
    if (modules[id]?.copiesOnly && modules[id]?.baseDisabled && ext[id]?.instances?.length) {
      parts['plugin-' + encodeURIComponent(id)] = copiesPart(id, ext[id].instances, modules[id].instanceBotIds)
      continue
    }
    const sections: Parts = {}
    for (const key of instanceSections(id, cfg.canvasInitialized))
      if (Object.hasOwn(global, key)) {
        sections[key] = global[key]
        delete global[key]
      }
    if (
      Object.keys(sections).length ||
      Object.hasOwn(ext, id) ||
      Object.hasOwn(modules, id)
    )
      parts['plugin-' + encodeURIComponent(id)] = {
        id,
        ...(Object.hasOwn(modules, id) && { state: modules[id] }),
        ...(Object.hasOwn(ext, id) && { settings: ext[id] }),
        sections,
      }
  }
  return parts
}
export function combine(parts: Parts) {
  const cfg = {
    ...parts.global,
    ext: Object.create(null),
    modules: Object.create(null),
  }
  for (const [key, part] of Object.entries(parts)) {
    if (key === 'global') continue
    if (key !== 'plugin-' + encodeURIComponent(part.id)) throw Error('插件配置名称不一致：' + key)
    Object.assign(cfg, part.sections)
    if (part.settings !== undefined) cfg.ext[part.id] = part.settings
    if (part.state !== undefined) cfg.modules[part.id] = part.state
  }
  return cfg
}
export type Entry = { packageName?: string; id: string; instance: string; uuid: string }
export const keyOf = (id: string, instance = '') => JSON.stringify([id, instance])
export function checked(entries: Entry[]): Map<string, Entry> {
  const result = new Map<string, Entry>()
  const ids = new Set<string>()
  if (!Array.isArray(entries)) throw Error('插件实例映射无效')
  for (const entry of entries) {
    pluginPackage(entry.id)
    const key = keyOf(entry.id, entry.instance)
    if (
      typeof entry.instance !== 'string' ||
      typeof entry.uuid !== 'string' ||
      !UUID.test(entry.uuid) ||
      result.has(key) ||
      ids.has(entry.uuid)
    )
      throw Error('插件实例映射冲突')
    result.set(key, { ...entry, packageName: pluginPackage(entry.id) })
    ids.add(entry.uuid)
  }
  return result
}
export function transaction<T>(
  operation: (
    dir: string,
    apply: (changes: Parts, preferred?: Entry[], legacy?: string[], tree?: CanvasTree) => void,
    read: () => Parts,
    mapping: () => Entry[],
  ) => T,
  reusable?: ReusablePolicy,
): T {
  const root = storageRoot()
  const dir = child(root, 'config')
  const index = join(child(root, 'mappings'), 'plugin-instances.json')
  function instanceFile(parent: string, uuid: string) {
    if (!UUID.test(uuid)) throw Error('插件实例映射无效')
    const path = join(child(parent, uuid), 'config.json')
    const legacy = join(parent, uuid + '.json')
    if (existsSync(legacy)) {
      regularFile(legacy)
      if (existsSync(path)) throw Error('插件存在两份实例配置：' + uuid)
      renameSync(legacy, path)
    }
    return path
  }
  const file = ({ uuid }: Entry) => {
    if (!UUID.test(uuid)) throw Error('插件实例映射无效')
    return join(child(child(dir, 'instances'), uuid), 'config.json')
  }
  function relocate(entry: Entry) {
    const [scope, name] = pluginPackage(entry.id).split('/')
    if (!existsSync(join(dir, scope, name))) return
    const parent = child(child(dir, scope), name)
    const old = instanceFile(parent, entry.uuid)
    if (!existsSync(old)) return
    regularFile(old)
    const destination = file(entry)
    if (existsSync(destination)) throw Error('插件存在两份实例配置：' + entry.uuid)
    renameSync(old, destination)
  }
  const legacyFile = (name: string) => {
    if (name !== 'global' && !/^plugin-[\w.%@-]+$/.test(name)) throw Error('无效的配置文件名')
    return join(dir, name + '.json')
  }
  const write = (path: string, value: any) => {
    regularFile(path)
    if (value !== null) atomic(path, value)
    else if (existsSync(path)) unlinkSync(path)
  }
  regularFile(join(dir, '.lock.sqlite'))
  const lock = acquireStoreLock(join(dir, '.lock.sqlite'))
  const journal = join(dir, '.pending.json')
  function replay(job: Parts, recovering = false) {
    if (job.format === 3) {
      let entries: Map<string, Entry>
      try {
        entries = checked(job.entries)
      } catch (error) {
        if (!recovering || !(error instanceof InvalidPluginPackage)) throw error
        renameSync(journal, join(dir, '.rejected-' + randomUUID() + '.json'))
        return
      }
      if (job.tree) {
        if (recovering) upgradeRootPlacement(job.tree)
        persistTree(dir, job.tree, [...entries.values()])
      }
      for (const [key, value] of Object.entries(job.put)) write(file(entries.get(key)!), value)
      if ('global' in job) write(legacyFile('global'), job.global)
      atomic(index, [...entries.values()])
      const retained = new Set([...entries.values()].map(row => row.uuid))
      for (const old of checked(job.retired).values()) if (!retained.has(old.uuid)) write(file(old), null)
      for (const name of job.legacy) write(legacyFile(name), null)
    } else {
      for (const [name, value] of Object.entries(job)) write(legacyFile(name), value)
    }
    unlinkSync(journal)
  }
  try {
    if (existsSync(journal)) replay(parse(journal), true)
    if (!existsSync(index) && existsSync(join(dir, 'root.json'))) {
      const tree = loadTree(dir)!
      if (tree.instances.every(row => typeof row.moduleId === 'string')) {
        const recovered = tree.instances.map(row => ({ id: row.moduleId, instance: row.instance, uuid: row.id }))
        const validated = [...checked(recovered).values()]
        checkBindings(tree, validated)
        atomic(index, validated)
      }
    }
    if (!existsSync(index) && readdirSync(dir).some((name) => name.startsWith('@'))) {
      const recovered: Entry[] = []
      for (const scope of readdirSync(dir).filter((n) => /^@[a-z0-9._-]+$/i.test(n))) {
        for (const name of readdirSync(child(dir, scope))) {
          const parent = child(child(dir, scope), name)
          const files = readdirSync(parent).flatMap(f => {
            if (UUID.test(f)) return existsSync(join(child(parent, f), 'config.json')) ? [f] : []
            return f.endsWith('.json') && UUID.test(f.slice(0, -5)) ? [f.slice(0, -5)] : []
          })
          const used = new Set<string>()
          for (const filename of files) {
            const main = parse(instanceFile(parent, filename))
            if (
              typeof main?.id !== 'string' ||
              !Object.hasOwn(main, 'sections') ||
              pluginPackage(main.id) !== scope + '/' + name
            )
              continue
            recovered.push({ id: main.id, instance: '', uuid: filename })
            used.add(filename)
            for (const { uuid } of main.instanceFiles || []) {
              if (!uuid) continue
              if (!UUID.test(uuid)) throw Error('插件实例映射无效')
              const item = parse(instanceFile(parent, uuid))
              recovered.push({ id: main.id, instance: item.id ?? item.name, uuid })
              used.add(uuid)
            }
          }
          if (files.some((f) => !used.has(f))) throw Error('插件配置缺少主实例记录：' + parent)
        }
      }
      checked(recovered)
      atomic(index, recovered)
    }
    let entries = checked(existsSync(index) ? parse(index) : [])
    let movedToRoot = false
    let treeState = loadTree(dir, [...entries.values()], () => { movedToRoot = true })
    let descriptors = new Map(treeState?.instances.map(row => [row.id, row]))
    const convert = entries.size && (!treeState || treeState.instances.some(row => !row.moduleId))
    if (convert) for (const entry of entries.values()) relocate(entry)
    function apply(changes: Parts, preferred: Entry[] = [], legacy: string[] = [], tree?: CanvasTree) {
      if (!Object.keys(changes).length && !tree) return
      const imported = checked(preferred)
      const used = new Set([...entries.values()].map((e) => e.uuid))
      const renamed = new Set<string>()

      for (const [previous, current] of [
        [legacyOneBot, oneBotModule],
        ['sandbox', sandboxAdapterId],
      ]) {
        if (changes['plugin-' + previous] !== null) continue
        for (const entry of entries.values())
          if (
            entry.id === previous &&
            imported.get(keyOf(current, entry.instance))?.uuid === entry.uuid
          ) {
            used.delete(entry.uuid)
            renamed.add(entry.uuid)
          }
      }
      const next = new Map(entries)
      const put: Parts = Object.create(null)
      const switches = new Map<string, ReturnType<typeof splitRecord>['switches']>()
      const keep = (id: string, instance: string, value: any) => {
        const key = keyOf(id, instance)
        const candidate = imported.get(key)
        const entry =
          (candidate && (tree || renamed.has(candidate.uuid)) ? candidate : entries.get(key)) ||
          (candidate && !used.has(candidate.uuid)
            ? candidate
            : {
                id, instance,
                uuid: UUID.test(instance) && !used.has(instance) &&
                  !existsSync(join(root, 'data', 'instances', instance)) &&
                  !existsSync(join(dir, 'instances', instance)) ? instance : randomUUID(),
              })
        used.add(entry.uuid)
        next.set(key, entry)
        const record = splitRecord(value, instance)
        const old = descriptors.get(entry.uuid)
        if (tree || !old || old.enabled !== record.switches.enabled || old.label !== record.switches.label)
          switches.set(entry.uuid, record.switches)
        if (entries.get(key)?.uuid !== entry.uuid || !isDeepStrictEqual(parse(file(entry)), record.body))
          put[key] = record.body
        return entry.uuid
      }
      for (const [name, value] of Object.entries(changes)) {
        if (name === 'global') continue
        const id = decodeURIComponent(name.slice(7))
        pluginPackage(id)
        if (name !== 'plugin-' + encodeURIComponent(id) || (value && value.id !== id))
          throw Error('插件配置名称不一致')
        for (const [key, e] of entries) if (e.id === id) next.delete(key)
        if (!value) continue
        const main = structuredClone(value)
        const instances = main.settings?.instances
        if (Array.isArray(instances)) {
          const seen = new Set<string>()
          main.instanceFiles = instances.map((item) => {
            const name = item?.id ?? item?.name
            if (typeof name !== 'string' || !name || seen.has(name)) return { inline: item }
            seen.add(name)
            if (main.state?.copiesOnly && main.state.instanceBotIds?.includes(id + '@' + name))
              item.managedBot = true
            return { uuid: keep(id, name, item) }
          })
          delete main.settings.instances
        }
        if (!main.state?.copiesOnly) keep(id, '', main)
      }
      const members = [...checked([...next.values()]).values()]
      const changed = tree || switches.size || !treeState || treeState.instances.some(row => !row.moduleId) ||
        entries.size !== next.size || members.some(row => entries.get(keyOf(row.id, row.instance))?.uuid !== row.uuid)
      if (changed && reusable) {
        const added = new Set(members.filter(row =>
          !entries.has(keyOf(row.id, row.instance))).map(row => packageName(row.id)))
        checkReuse(members.filter(row => added.has(packageName(row.id))), reusable)
      }
      if (changed && organized(root)) {
        for (const row of members)
          if (entries.get(keyOf(row.id, row.instance))?.uuid !== row.uuid)
            verifyInstanceOwner(root, row.id, row.uuid)
      }
      const retained = new Set(members.map(row => row.uuid))
      const updated = changed ? planTree(dir, [...entries.values()], members, tree) : undefined
      if (updated) {
        for (const row of updated.instances) {
          const values = switches.get(row.id)
          if (!values) continue
          if (tree && (row.enabled !== values.enabled || row.label !== values.label))
            throw Error('备份与实例开关或名称不一致：' + row.id)
          delete row.enabled
          delete row.label
          Object.assign(row, values)
        }
        checkBindings(updated, members)
      }
      const job = {
        format: 3,
        entries: members,
        tree: updated,
        put,
        retired: [...entries.values()].filter(row => !retained.has(row.uuid)),
        legacy,
        ...(Object.hasOwn(changes, 'global') && { global: changes.global }),
      }
      atomic(journal, job)
      replay(job)
      entries = next
      if (updated) {
        treeState = updated
        descriptors = new Map(updated.instances.map(row => [row.id, row]))
      }
    }
    const legacy = readdirSync(dir)
      .filter((name) => name.startsWith('plugin-') && name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
    if (legacy.length) {
      const changes: Parts = Object.create(null)
      for (const name of legacy) {
        const part = parse(legacyFile(name))
        if (entries.has(keyOf(part.id))) throw Error('新旧插件配置同时存在：' + part.id)
        changes[name] = JSON.parse(JSON.stringify(part), migrateLocalPath)
      }
      if (existsSync(legacyFile('global')))
        changes.global = JSON.parse(JSON.stringify(parse(legacyFile('global'))), migrateLocalPath)
      apply(changes, [], legacy)
    }
    function readRecord(entry: Entry) {
      const raw = parse(file(entry))
      const row = descriptors.get(entry.uuid)
      return row?.moduleId ? joinRecord(raw, row) : raw
    }
    const read = () => {
      const parts: Parts = Object.create(null)
      if (existsSync(legacyFile('global'))) parts.global = parse(legacyFile('global'))
      const byUuid = new Map([...entries.values()].map((e) => [e.uuid, e]))
      for (const entry of entries.values()) {
        if (entry.instance) continue
        const main = readRecord(entry)
        if (main.id !== entry.id) throw Error('插件配置与映射不符')
        if (main.instanceFiles) {
          main.settings.instances = main.instanceFiles.map((ref) => {
            if (Object.hasOwn(ref, 'inline')) return ref.inline
            const item = byUuid.get(ref.uuid)
            if (!item?.instance || item.id !== entry.id) throw Error('插件实例配置与映射不符')
            return readRecord(item)
          })
          delete main.instanceFiles
        }
        parts['plugin-' + encodeURIComponent(entry.id)] = main
      }
      for (const { id, instance } of entries.values()) {
        if (!instance || entries.has(keyOf(id))) continue
        const name = 'plugin-' + encodeURIComponent(id)
        const part = parts[name] ??= copiesPart(id, [])
        const item = readRecord(entries.get(keyOf(id, instance))!)
        if (item.managedBot === true) {
          ;(part.state.instanceBotIds ??= []).push(id + '@' + instance)
          delete item.managedBot
        }
        part.settings.instances.push(item)
        if (item.enabled !== false) part.state.enabled = true
      }
      return parts
    }
    if (convert) apply(read())
    else if (movedToRoot && treeState) apply({}, [], [], treeState)
    const result = operation(dir, apply, read, () => [...entries.values()])
    if (organized(root)) bindInstanceData(root, [...entries.values()])
    return result
  } finally {
    lock.close()
  }
}
