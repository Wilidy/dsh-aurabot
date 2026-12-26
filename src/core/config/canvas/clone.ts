import { appendOrder } from './placement.ts'
import { voiceInstanceFields } from '../shape/voice-instance.ts'
import { getAt, parentOf } from '../state/secrets.ts'
import { randomUUID } from 'node:crypto'
import { instanceSettings } from '../plugin-settings.ts'
import type { SettingsField } from '../shape/schema.ts'
import { isObj, type RawConfig } from '../state/shared.ts'
import { indexTree, type CanvasTree, type CanvasInstance } from './tree.ts'

export interface CloneDefinition {
  reusable: boolean
  adapter?: boolean
  fields: readonly SettingsField[]
}

export type CloneRequest = {
  id: string
  revision: number
  single?: boolean
  preview?: boolean
  dirty?: ReadonlySet<string>
}

export type CloneSummary = {
  created?: string
  groupId?: string
  revision: number
  groups: number
  instances: number
  skipped: { id: string; moduleId: string }[]
}

export function planClone(current: CanvasTree, request: CloneRequest, catalog: ReadonlyMap<string, CloneDefinition>) {
  if (request.revision !== current.revision) throw Error('分组已更新，请刷新后再操作')
  const { groups, children } = indexTree(current)
  const tree = structuredClone(current)
  const ids = new Map<string, string>()
  const copies: { source: CanvasInstance; copy: CanvasInstance }[] = []
  const summary: CloneSummary = { revision: current.revision, groups: 0, instances: 0, skipped: [] }
  function duplicate(child: CanvasInstance, groupId: string, order: number) {
    if (!catalog.get(child.moduleId)?.reusable) {
      summary.skipped.push({ id: child.id, moduleId: child.moduleId })
      return
    }
    if (request.dirty?.has(child.id)) throw Error('请先处理未保存的配置：' + child.id)
    const uuid = randomUUID()
    ids.set(child.id, uuid)
    const copy = {
      id: uuid, instance: uuid, groupId, packageId: child.packageId,
      moduleId: child.moduleId, order, enabled: false,
      ...(child.label !== undefined && { label: child.label }),
    }
    tree.instances.push(copy)
    copies.push({ source: child, copy })
  }
  if (request.single) {
    const entry = current.instances.find(row => row.id === request.id)
    if (!entry) throw Error('原实例已移除')
    duplicate(entry, entry.groupId, appendOrder(children.get(entry.groupId)!))
    if (!copies.length) throw Error('该插件不支持复制配置。')
    summary.created = copies[0].copy.id
    summary.instances = 1
    indexTree(tree)
    return { tree, ids, copies, summary }
  }
  const source = groups.get(request.id)
  if (!source?.parentId) throw Error('请选择一个非根分组')
  const queue = [source]
  for (const group of queue) {
    if (request.dirty?.has(group.id)) throw Error('请先处理未保存的配置：' + group.id)
    const id = randomUUID()
    ids.set(group.id, id)
    const top = group === source
    const parentId = top ? source.parentId : ids.get(group.parentId!)!
    tree.groups.push({
      id, parentId, enabled: false,
      label: top ? group.label + ' 副本' : group.label,
      order: top ? appendOrder(children.get(parentId)!) : group.order,
    })
    summary.groups++
    for (const child of children.get(group.id)!) {
      if ('parentId' in child) {
        queue.push(child)
        continue
      }
      duplicate(child, id, child.order)
    }
  }
  summary.instances = copies.length
  indexTree(tree)
  return { tree, ids, copies, summary }
}

const privateKey = /password|passwd|secret|token|cookie|credential|authorization|api[_-]?key|private[_-]?key|^session(?:id|key|data)?$|ticket|^__proto__$|^prototype$|^constructor$/i

export function copyVoiceSettings(primary: RawConfig, settings: RawConfig, instance: string) {
  const input = instance ? instanceSettings(settings, [], instance) : primary
  const result: RawConfig = {}
  for (const [name, , kind] of voiceInstanceFields) {
    if (kind === 'secret') continue
    const path = name.split('.')
    const value = getAt(input, path)
    if (typeof value !== 'number' && typeof value !== 'string') continue
    if (typeof value === 'string' && (/^[a-z][\w+.-]*:\/\/[^/\s]*@/i.test(value) ||
        /[?&](?:token|key|api[_-]?key|password|access_token|authorization|secret|signature)=/i.test(value))) continue
    parentOf(result, path, true)[path.at(-1)] = value
  }
  return result
}

export function copySettings(
  settings: RawConfig, instance: string, fields: readonly SettingsField[], ids: ReadonlyMap<string, string>,
  markBindings = false,
) {
  function copy(value: unknown, field?: SettingsField): unknown {
    if (field?.type === 'password' || field?.role === 'secret') return
    if (typeof value === 'string') {
      if (/^[a-z][\w+.-]*:\/\/[^/\s]*@/i.test(value) || /[?&](?:token|api[_-]?key|password|access_token)=/i.test(value)) return
      return ids.get(value) ?? value
    }
    if (Array.isArray(value)) return value.map(item => copy(item, field?.item)).filter(item => item !== undefined)
    if (!isObj(value)) return value
    const result: RawConfig = {}
    for (const [name, item] of Object.entries(value)) {
      if (privateKey.test(name)) continue
      const child = field?.fields?.find(f => f.key === name) ?? field?.item
      if (field?.fields && !child) continue
      const saved = copy(item, child)
      if (saved !== undefined) result[name] = saved
    }
    if (markBindings && typeof value.adapterId === 'string') result.pending = true
    return result
  }
  const input = instanceSettings(settings, fields, instance)
  const result: RawConfig = {}
  for (const field of fields) {
    if (privateKey.test(field.key) || !Object.hasOwn(input, field.key)) continue
    const saved = copy(input[field.key], field)
    if (saved !== undefined) result[field.key] = saved
  }
  return result
}
