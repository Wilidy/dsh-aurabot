import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { UUID } from '../../config/canvas/tree.ts'
import { directory, regularFile } from '../../config/state/disk.ts'
import { storageRoot } from '../../store/version-root.ts'
import { instanceSettings, mergePluginSettings } from '../../config/plugin-settings.ts'
import { isSchema, type AnySchema } from '../../config/shape/schema.ts'
import type { ModuleRecord } from '../loader.ts'

export const inspectName = 'aura-tool-inspect_tool_config'

export function toolConfigPath(uuid: string) {
  return join(storageRoot(), 'config', 'instances', uuid, 'config.json')
}

export function instanceToolName(name: string, rec: ModuleRecord, uuid?: string) {
  const digest = createHash('sha256').update(JSON.stringify([uuid ?? rec.key, name])).digest('hex')
  const id = uuid?.replaceAll('-', '').slice(0, 16) ?? digest.slice(8, 24)
  return name.slice(0, 37) + '__i' + id + digest.slice(0, 8)
}

function branches(nodes: AnySchema[]) {
  const result = new Set(nodes)
  for (const node of result) {
    if (node.type === 'union' || node.type === 'intersect')
      for (const child of node.list ?? []) result.add(child)
    if (node.type === 'transform' && node.inner) result.add(node.inner)
  }
  return [...result]
}

function project(value: unknown, schemas: AnySchema[], depth = 0): unknown {
  if (depth > 32 || !schemas.length) return
  const nodes = branches(schemas)
  if (nodes.some(node => node.meta?.role === 'secret')) return
  if (Array.isArray(value)) {
    return value.map((item, i) => project(item, nodes.flatMap(node => {
      if (node.type === 'tuple') return node.list?.[i] ?? []
      return node.type === 'array' && node.inner ? node.inner : []
    }), depth + 1)).filter(item => item !== undefined)
  }
  if (!value || typeof value !== 'object') return value
  const output: Record<string, unknown> = Object.create(null)
  for (const [key, item] of Object.entries(value)) {
    const fields = nodes.flatMap(node => {
      if (node.type === 'dict' && node.inner) return node.inner
      return node.type === 'object' && node.dict && Object.hasOwn(node.dict, key) ? node.dict[key] : []
    })
    const clean = project(item, fields, depth + 1)
    if (clean !== undefined) output[key] = clean
  }
  return output
}

export function inspectSettings(rec: ModuleRecord, cfg, uuid: string) {
  const { def, moduleId, instance } = rec
  if (!UUID.test(uuid) || !isSchema(def.config) || moduleId === 'filter') return
  const dir = directory(directory(storageRoot(), 'config'), 'instances')
  regularFile(join(directory(dir, uuid), 'config.json'))
  const fields = def.settings ?? []
  const raw = cfg.ext?.[moduleId]
  if (instance && !raw?.instances?.some(row => (row.id ?? row.name) === instance)) return
  const input = instanceSettings(raw, fields, instance)
  return project(mergePluginSettings(def.defaults ?? {}, input, fields), [def.config])
}
