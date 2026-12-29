import type { CommunityModuleEntry } from './catalog.ts'

import { packageSource } from './plugin-links.ts'
export { packageSource, validPluginLinks } from './plugin-links.ts'

type Entry = Pick<CommunityModuleEntry, 'id' | 'name' | 'displayName' | 'packageName' | 'source' | 'requires' | 'provides' | 'requiredPlugins'>
export type Requirement = { label: string; query: string; missing: boolean; problem?: string }

export function catalogRequirements(entries: readonly Entry[], installed: ReadonlySet<string>, available: (service: string) => boolean) {
  const codes = new Map<string, Entry>()
  const sources = new Map<string, Entry[]>()
  const services = new Map<string, Entry[]>()
  const add = (index: Map<string, Entry[]>, key: string, item: Entry) => {
    const rows = index.get(key)
    if (rows) rows.push(item)
    else index.set(key, [item])
  }
  for (const row of entries) {
    codes.set(row.id, row)
    if (row.packageName) codes.set(row.packageName, row)
    for (const service of row.provides || []) add(services, service, row)
    const ref = packageSource(row.source)
    if (ref) {
      add(sources, ref.repository, row)
      if (ref.path) add(sources, ref.repository + '/' + ref.path, row)
    }
  }
  return (entry: Entry) => {
    const result = new Map<string, Requirement>()
    const label = (row: Entry) => row.displayName || row.name || row.id
    const addPlugin = (row: Entry) => {
      result.set(row.id, {
        label: label(row), query: row.id, missing: !installed.has(row.id) && (!row.packageName || !installed.has(row.packageName)),
        ...(row.id === entry.id && { missing: true, problem: '插件不能依赖自身' }),
      })
    }
    for (const link of entry.requiredPlugins ?? []) {
      const parsed = packageSource(link)
      if (!parsed) continue
      const key = parsed.repository + (parsed.path ? '/' + parsed.path : '')
      const matches = sources.get(key) || []
      if (matches.length === 1) addPlugin(matches[0])
      else {
        const hint = parsed.path.split('/').at(-2) || parsed.repository.split('/')[1]
        result.set(key, { label: hint, query: hint, missing: true,
          problem: matches.length ? '仓库包含多个插件，请指定 package.json' : '市场尚未收录此依赖' })
      }
    }
    for (const id of entry.requires ?? []) {
      const named = codes.get(id)
      if (named) { addPlugin(named); continue }
      const providers = services.get(id) || []
      const missing = !installed.has(id) && !available(id)
      if (!providers.length) {
        if (missing) result.set(id, { label: id, query: id.includes('/') ? id : 'service:' + id, missing: true })
        continue
      }
      const declared = providers.find(row => result.has(row.id))
      if (declared) {
        const row = result.get(declared.id)!
        if (missing && !row.missing) row.problem = '当前版本未提供服务 ' + id
        continue
      }
      const target = providers.length === 1 ? providers[0] : null
      const key = target?.id || 'service:' + id
      const present = providers.some(row => installed.has(row.id) || (row.packageName && installed.has(row.packageName)))
      result.set(key, { label: providers.map(label).join(' 或 '), query: key, missing: missing && !present,
        ...(missing && present && { problem: '当前版本未提供服务 ' + id }) })
    }
    return [...result.values()]
  }
}
