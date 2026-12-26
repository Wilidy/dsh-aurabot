import { validDependencies, type Dependencies } from './dependency-declaration.ts'
import type { ServiceError } from '../service/registry.ts'
import { isSchema, type SettingsField } from '../config/shape/schema.ts'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { entryOf as entryOfManifest, readManifest, type ModuleManifest } from './manifest.ts'
import { dataDir } from '../store/index.ts'
import { createHash } from 'node:crypto'

export const API_VERSION = 3
export const MIN_API_VERSION = 3

export interface ModuleDef {
  id: string
  name?: string
  description?: string
  toolGroups?: Record<string, { summary: string; actions: Record<string, string> }>
  usage?: string
  configSections?: Array<{ title: string; fields: string[] }>
  version?: string
  api?: number

  packageDir?: string
  kind?: 'plugin' | 'adapter' | 'service'

  reusable?: boolean
  scoped?: boolean
  protocol?: string
  panel?: string | ((...args: any[]) => unknown)
  inject?: Dependencies
  capabilities?: string[]
  defaults?: Record<string, unknown>
  settings?: Array<Omit<Partial<SettingsField>, 'type'> & { type?: string }>
  config?: unknown
  apply?: (...args: never[]) => unknown
  [key: string]: unknown
}

export interface ModuleRecord {
  key: string

  moduleId: string

  instance?: string
  id: string
  def: ModuleDef
  source: 'builtin' | 'user'
  exports: Record<string, any> | null
  offs: Array<() => void>
  components?: Map<symbol, string>
  tools: any[]
  toolSummary?: string | ((where: any) => string)

  chatDefaults?: {
    values: import('../../types/plugin/ctx.ts').ChatPolicyDefaults
    accepts?: (input: any) => boolean
    generation: symbol
  }

  contexts: import('./kernel/prompts.ts').PromptBlock[]

  rules: any[]
  dshTools: any[]
  errors: any[]
  startedAt: number

  dir?: string

  network?: import('./context/network-hook.ts').NetworkResolver
  lifetime: AbortController
  stopped?: boolean

  cleaning?: boolean

  fallback?: boolean

  replaces?: string
}

export interface ModuleError {
  invalidConfig?: boolean
  startupFailed?: boolean
  disabledAfterFailure?: boolean
  conflictWith?: string
  service?: ServiceError
  adapter?: boolean
  message: string
  at: number
  source?: string
  fallback?: boolean
}

export interface UserModule {
  file: string
  single?: boolean
  developmentRoot?: string
  manifest?: ModuleManifest
  localDevelopment?: boolean
  hasInstalledCopy?: boolean
  id: string
  dir: string
  safe?: boolean
  version?: string
  [key: string]: unknown
}

export const REPO = fileURLToPath(new URL('../../..', import.meta.url))
export const PKG = join(REPO, 'packages')
export const BUILTIN_DIR = join(PKG, 'modules')

export const builtinDir = () => BUILTIN_DIR

export const ID_RE = /^(?:[a-z][a-z0-9-]{1,39}|[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9-]{0,39})$/
export const DOC = 'API.md'
export const TYPES = 'aurabot.d.ts'

export const DOC_SRC = 'sdk/API.md'
export const TYPES_SRC = 'sdk/aurabot.d.ts'

export const userDir = () => dataDir('modules')

export function idDir(id: string) {
  const parts = String(id || '')
    .replace(/^@/, '')
    .split('/')
  const legacy = join(userDir(), ...parts)
  if (parts.length === 2 && !existsSync(legacy)) {
    const scoped = join(userDir(), '@' + parts[0], parts[1])
    if (existsSync(scoped)) return scoped
  }
  return legacy
}

export const instanceKey = (id: string, instance: string) => `${id}@${instance}`

export const INSTANCE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i

export const SKIP_DIRS = new Set(['node_modules', '.aurabot-cache', '.git'])
export const SNAP = '.aurabot-cache'

export function filesOf(dir, base = dir, out = [], exclude?: Set<string>) {
  let list = []
  try {
    list = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    return out
  }
  for (const e of list) {
    if (dir === base && exclude?.has(e.name)) continue
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) filesOf(full, base, out, exclude)
    } else if (e.isFile()) out.push(relative(base, full))
  }
  return out
}

export function stampOf(dir, files?: Map<string, string>, exclude?: Set<string>) {
  const hash = createHash('sha256')
  for (const f of filesOf(dir, dir, [], exclude).sort()) {
    try {
      const stat = statSync(join(dir, f), { bigint: true })
      const value = JSON.stringify([f, String(stat.mtimeNs), String(stat.ctimeNs), String(stat.size)])
      hash.update(value)
      files?.set(join(dir, f), value)
    } catch {
      hash.update(JSON.stringify([f, null]))
    }
  }
  return hash.digest('hex')
}

export function stampOfTarget(u, files?: Map<string, string>) {
  if (!u) return ''
  if (u.single) {
    try {
      const stamp = String(statSync(u.file, { bigint: true }).ctimeNs)
      files?.set(u.file, stamp)
      return stamp
    } catch {
      return ''
    }
  }
  const exclude = u.developmentRoot || u.localDevelopment ? new Set(['client', 'dist']) : undefined
  if (u.file === join(u.dir, 'src/index.ts')) exclude?.add('lib')
  return stampOf(u.dir, files, exclude)
}

export const entryOf = (dir) => entryOfManifest(dir)

export function scanUser(root = userDir()) {
  const out = []
  let names = []
  try {
    names = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    return out
  }
  const seenIds = new Set<string>()
  const push = (dir, id) => {
    if (seenIds.has(id)) return
    const { manifest } = readManifest(dir, { id })
    const file = manifest?.entry ?? entryOf(dir)
    if (file) {
      seenIds.add(id)
      out.push({ id, dir, file, manifest })
    }
  }

  const sorted = [...names].sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
    if (a.name.endsWith('.js') !== b.name.endsWith('.js')) return a.name.endsWith('.js') ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  for (const e of sorted) {
    if (/^[_.]/.test(e.name)) continue

    if (!e.isDirectory()) {
      if (!e.isFile()) continue
      const extLen = e.name.endsWith('.mjs') ? 4 : e.name.endsWith('.js') ? 3 : 0
      if (!extLen) continue
      const id = e.name.slice(0, -extLen)
      if (!ID_RE.test(id) || seenIds.has(id)) continue
      seenIds.add(id)
      out.push({ id, dir: root, file: join(root, e.name), single: true })
      continue
    }
    const dir = join(root, e.name)

    const own = existsSync(join(dir, 'package.json')) || entryOf(dir)
    if (own) {
      push(dir, e.name)
      continue
    }
    let subs = []
    try {
      subs = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      continue
    }
    for (const sub of subs) {
      if (!sub.isDirectory() || /^[_.]/.test(sub.name)) continue
      const id = `${e.name.replace(/^@/, '')}/${sub.name}`
      if (ID_RE.test(id) && (root !== userDir() || join(dir, sub.name) === idDir(id)))
        push(join(dir, sub.name), id)
    }
  }
  return out
}

export function checkDef(def, id) {
  if (!def || typeof def !== 'object') return '入口要具名导出 apply(ctx, config)（看 API.md）'
  if (typeof def.apply !== 'function') return '模块里没有 apply(ctx, config) 函数'
  if (!ID_RE.test(String(def.id || id || '')))
    return `模块 id「${def.id ?? id ?? ''}」不对：小写字母开头，只能有小写字母、数字和 -，2~40 个字`

  if (id && def.id && def.id !== id && def.id !== String(id).split('/').pop())
    return `模块 id「${def.id}」要和文件夹名「${id}」一样`
  if (def.inject !== undefined && !validDependencies(def.inject))
    return 'inject 应为服务名称数组或包含依赖要求的对象'
  if (
    def.config !== undefined &&
    (!isSchema(def.config) || !['object', 'intersect'].includes(def.config.type))
  )
    return 'config 应使用 Schema.object() 声明'
  const want = Number(def.api ?? API_VERSION)
  if (want > API_VERSION)
    return `这个模块要扩展接口 v${want}，现在的插件只有 v${API_VERSION}，先更新插件`
  if (want < MIN_API_VERSION)
    return `这个模块是按扩展接口 v${want} 写的，现在最低支持 v${MIN_API_VERSION}，按更新说明改一下`
  return ''
}

export function namedModuleDef(mod) {
  if (!mod) return undefined
  const apply = typeof mod.apply === 'function' ? mod.apply : null
  if (!apply) return undefined
  const raw = {
    name: mod.name,
    description: mod.description,
    configSections: Array.isArray(mod.configSections)
      ? mod.configSections.filter(
          (section) =>
            typeof section?.title === 'string' &&
            Array.isArray(section.fields) &&
            section.fields.every((key) => typeof key === 'string'),
        )
      : undefined,
    usage: typeof mod.usage === 'string' ? mod.usage : undefined,
    toolSummary: typeof mod.toolSummary === 'function' || typeof mod.toolSummary === 'string'
      ? mod.toolSummary : undefined,
    toolGroups: mod.toolGroups,
    toolNames: Array.isArray(mod.toolNames)
      ? mod.toolNames.filter((n) => typeof n === 'string' && n.trim()) : undefined,
    version: mod.version,
    kind: mod.kind,
    sidebarIcon: mod.sidebarIcon,
    reusable: mod.reusable,
    scoped: mod.scoped,
    reloadOnConfig: mod.reloadOnConfig,
    panel: mod.panel,
    tab: mod.tab,
    navGroup: mod.navGroup,
    platforms: mod.platforms,
    config: mod.config ?? mod.Config,
    capabilities: mod.capabilities,
    inject: mod.inject,
    api: mod.api,
    openDatabaseBackend: mod.openDatabaseBackend,
    apply: mod.apply,
  }
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined))
}
