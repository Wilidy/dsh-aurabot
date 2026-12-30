import { safeMode } from '../../runtime/safe-mode.ts'
import { indexChatPolicies, rootPolicies } from './chat-policy.ts'
import { createGroupAccess } from './group-access.ts'
import { runService } from '../context/execution.ts'
import { createRenderers } from '../context/renderer.ts'
import type { AddInstance } from '../../config/canvas/types.ts'
import type { CloneDefinition, CloneRequest, CloneSummary } from '../../config/canvas/clone.ts'
import { groupState } from './groups.ts'
import { type TreeEdit } from '../../config/canvas/edit.ts'
import { type CanvasTree } from '../../config/canvas/tree.ts'
import { createImageProviders } from '../../service/image-providers.ts'
import { watchChanges } from '../../support/changes.ts'
import { moduleChanges } from './changes.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { reloadLines, shouldLogReload } from '../../support/log/dev-reload.ts'
import { serviceScopes } from './service-scopes.ts'
import { bindApplication } from '../context/application.ts'
import { Context as RuntimeContext } from '../context/runtime.ts'
import { storageRoot } from '../../store/layout.ts'
import { observeService } from '../../service/observe.ts'
import { serviceHealth } from './service-health.ts'
import { ModuleRoutes } from './routes.ts'
import { isSchema, schemaDefaults, schemaToSettings } from '../../config/shape/schema.ts'
import { join, relative } from 'node:path'
import type { SettingsField } from '../../config/shape/schema.ts'
import { defaultSwitch, frameworkDefault, pluginSources } from './sources.ts'
import { createImporter } from '../importer.ts'
import { INSTANCE_RE, instanceKey } from '../loader.ts'
import type { ModuleDef, ModuleRecord, ModuleError, UserModule } from '../loader.ts'
import { createModuleEvents } from './events.ts'
import { createAdapterCatalog } from './adapters.ts'
import { trackDependencies } from './dependencies.ts'
import { toolService } from '../tool-definition.ts'
import { ServiceError, ServiceRegistry } from '../../service/registry.ts'
import type { StopOptions } from './module-lifecycle.ts'

export function createModuleState({
  ctx,
  core,
  getConfig,
  setConfig,
  logger,
  version,
  builtins,
  personaMemoryRuntime,
  deliverModule = undefined,
  chatLog = undefined,
  initialServices = {},
  readGroups = undefined as (() => CanvasTree) | undefined,
  writeGroups = undefined as ((change: TreeEdit, revision: number, dirty?: ReadonlySet<string>) => CanvasTree) | undefined,
  insertInstance = undefined as ((request: AddInstance, reusable: (id: string) => boolean) => string) | undefined,
  saveScope = undefined as import('../../config/state/scoped-edit.ts').ScopeSaver | undefined,
  copyGroup = undefined as ((request: CloneRequest, catalog: ReadonlyMap<string, CloneDefinition>) => CloneSummary) | undefined,
  isRunning = () => true,
}, hooks: {
  stop(key: string, options?: StopOptions): boolean
  requestSync(ids: Set<string>): Promise<void>
}) {

  const log = logger.child('modules')
  const builtinDefs = new Map<string, ModuleDef>(
    (builtins as ModuleDef[]).map((d) => [d.id, prepareDef(d)]),
  )
  const { devDir, roots, scanSources } = pluginSources(builtinDefs)
  const importer = createImporter(...roots)
  const scanUser = () => [...scanSources().values()]
  const fields = new Map<string, SettingsField[]>()
  for (const [id, def] of builtinDefs) {
    if (isSchema(def.config)) fields.set(id, schemaToSettings(def.config))
  }
  const definitions = new Map<string, ModuleDef>()
  const live = new Map<string, ModuleRecord>()
  const errors = new Map<string, ModuleError>()
  const routes = new ModuleRoutes()
  const pages = new Map()
  const views = new WeakMap<ModuleRecord, WeakMap<object, Map<string, object>>>()
  const localProviders = {
    transcribe: 'asr',
    convertSpeech: 'song',
    generateVideo: 'video',
    generateImage: 'imagegen',
  }
  const services = new ServiceRegistry((name, provider, impl) => {
    const key = provider ?? localProviders[name] ?? name
    const rec = live.get(key)
    if (!rec) return impl
    const monitored = rec.def.kind === 'service' || rec.exports?.testService
    if (!monitored && (!readGroups || !provider)) return impl
    let instances = views.get(rec)
    if (!instances) views.set(rec, (instances = new WeakMap()))
    let names = instances.get(impl)
    if (!names) instances.set(impl, (names = new Map()))
    if (!names.has(name))
      names.set(
        name,
        observeService(impl, name, () => monitored ? probes.begin(key, rec) : undefined,
          () => !rec.stopped && live.get(key) === rec, fn => runService(rec, fn)),
      )
    return names.get(name)
  })
  services.provide('tools', toolService, '@core')
  for (const [name, service] of Object.entries(initialServices))
    services.provide(name, service, '@core')
  const hostContext = new RuntimeContext()
  const images = createImageProviders()
  services.provide('image-providers', images, '@core')
  hostContext.dynamicSchemas.forPlugin(images, () => {}).set('imagegen.providers', images.options)
  const runtime = {
    groups: groupState(readGroups?.()),
    selectPolicy: undefined as ReturnType<typeof indexChatPolicies> | undefined,
    generation: 0,
    navigationRevisionCounter: 0,
    watching: undefined as ReturnType<typeof watchChanges> | undefined,
    disposed: false,
    healthRevision: 0,
    resyncRequested: false,
  }
  const isAdapter = (id: string) =>
    (builtinDefs.get(id) ?? definitions.get(id) ?? installed.get(id)?.manifest)?.kind === 'adapter'
  const access = createGroupAccess({
    state: () => runtime.groups,
    config: getConfig,
    isAdapter,
    instanceOf: (platform, id) => core.adapters?.instanceOf?.(platform, id),
    bot: (platform, id) => core.bots?.get?.(id, platform),
  })
  const renderers = createRenderers(() => runtime.groups, live, message => log.warn(message))
  const unbind = core.pipeline && bindApplication(core.pipeline, hostContext, renderers)
  void hostContext.start().catch((error) => log.warn(String(error)))
  const events = createModuleEvents(note, access.allows)
  const { emit, emitAsync, claim, filter, filterSync } = events
  const revisions = new Map()

  const bumpNavigation = () => {
    runtime.navigationRevisionCounter++
  }
  const userSeen = new Map()

  const instanceSeen = new Map()
  const replacing = new Set<string>()
  const recentUpdates: Array<{
    id: string
    action: string
    at: number
    duration: number
    failed: boolean
    paths: string[]
  }> = []
  function report(id: string, action: string, paths: string[], began: number, failed = false) {
    const at = Date.now()
    const duration = at - began
    recentUpdates.unshift({ id, action, at, duration, failed, paths })
    recentUpdates.length = Math.min(30, recentUpdates.length)
    if (!devDir) return
    const lines = reloadLines(`${action} (${duration} ms)`, paths.length ? paths : [id], { failed })
    if (failed) console.error(lines)
    else if (shouldLogReload()) console.log(lines)
  }
  const scopes = serviceScopes(
    hostContext, services, () => runtime.groups,
    (available, owns) => trackDependencies(
      available, live, errors, hooks.stop, hooks.requestSync,
      error => log.warn(String(error)), key => !runtime.disposed && owns(key),
    ),
    error => log.warn(String(error)),
  )

  const network: import('../context/network-hook.ts').NetworkResolver = (rec, inherited) => {
    if (runtime.disposed || rec.stopped || live.get(rec.key) !== rec) throw Error('插件已停止：' + rec.key)
    const registry = scopes.get(rec.key).services
    const http = inherited ? registry.inherited('http') : registry.get('http')
    return http?.networkPolicy?.()
  }

  const coreModules = new Set(['chat', 'chat-tools', 'image-recovery', ...rootPolicies.keys()])
  for (const [key, id] of rootPolicies) {
    const def = builtinDefs.get(id)
    if (def) builtinDefs.set(key, { ...def, id: key })
  }
  function needsRootPolicy(id: string) {
    if (!getConfig().canvasInitialized || !getConfig().modules?.[id] || getConfig().modules[id].removed)
      return false
    let scoped = false
    let rootCopy = false
    for (const [key, row] of runtime.groups.placement) {
      if (row.id !== id) continue
      if (row.ancestors.length) scoped = true
      else if (key === id) return false
      else rootCopy = true
    }
    if (rootCopy) return id === 'persona' && getConfig().modules[id].enabled !== false &&
      instancesOf(id).some(copy => copy.enabled && runtime.groups.placement.get(instanceKey(id, copy.id))?.ancestors.length === 0)
    return scoped
  }
  const externalAdapter = (def?: { id?: string; kind?: string }) =>
    def?.kind === 'adapter' && def.id !== sandboxAdapterId

  const moving = new Map<string, symbol>()

  const paused = () => getConfig().enabled === false || !isRunning()
  const modCfg = (id: string) => {
    const builtin = builtinDefs.get(id)
    const config = getConfig()
    // 对话由适配器驱动。旧分组和多实例仅保留原来的会话边界、过滤器和启停状态。
    if (id === 'chat' && builtin) {
      const scoped = runtime.groups.placement.get(id)?.ancestors.length || config.ext?.chat?.instances?.length
      return {
        enabled: true,
        ...(scoped && config.modules?.chat),
        configured: false, useBuiltin: true, removed: false,
      }
    }
    const configured = !config.canvasInitialized || Object.hasOwn(config.modules ?? {}, id)
    const internal = !configured && frameworkDefault(id, builtin)
    const policy = rootPolicies.get(id)
    return {
      enabled: config.canvasInitialized ? internal : defaultSwitch(id, builtin),
      ...config.modules?.[id],
      configured,
      ...(internal && { useBuiltin: true }),
      ...(policy && { enabled: !!builtin && needsRootPolicy(policy), useBuiltin: true, configured: false }),
      ...(builtin?.kind === 'adapter' && { removed: false }),
      ...(coreModules.has(id) && { removed: false }),
    }
  }
  const isEnabled = (id) =>
    !paused() &&
    !['shangxueink/subscription-router', 'shangxueink/commands', 'aureth-labs/hello'].includes(id) &&
    modCfg(id).enabled !== false &&
    !modCfg(id).removed
  const isUserOn = () => !safeMode(getConfig())
  const installed = new Map<string, UserModule>()
  function missingService(name: string) {
    const providers = [...installed.values()]
      .filter(u => u.manifest?.provides?.includes(name))
      .map(u => {
        const label = u.manifest?.name || u.id
        if (modCfg(u.id).enabled === false) return label + '未启用'
        const err = errors.get(u.id)
        return err ? label + '启动失败（' + err.message.slice(0, 160) + '）' : label
      })
    const hint = providers.length ? '，请检查' + providers.join('、') : ''
    return new ServiceError(name, true, '缺少服务「' + name + '」' + hint + '。可在插件市场搜索 service:' + name)
  }
  const changes = moduleChanges(installed, importer, (id, files, began, error) => {
    const paths = files.map((file) => relative(installed.get(id)!.dir, file))
    report(id, `面板 ${id} ${error ? '编译失败' : '热重载完成'}`, paths, began, !!error)
    if (error) return log.warn(`面板 ${id} 编译失败`, error.message)
    runtime.healthRevision++
    for (const notify of healthListeners) notify()
  })
  const inspected = new Map<string, { def: ModuleDef; file: string; stamp: string }>()

  function installedDefinition(id: string, source?: UserModule): ModuleDef {
    const builtin = builtinDefs.get(id)
    if (source && !(builtin && (modCfg(id).useBuiltin || !isUserOn()))) {
      return inspected.get(id)?.def ?? { ...source.manifest, id }
    }
    return builtin ?? { id }
  }

  const adapterCatalog = createAdapterCatalog(
    builtinDefs,
    live,
    installed,
    isUserOn,
    (id) => Boolean(modCfg(id).useBuiltin),
    (id) => Boolean(modCfg(id).removed),
  )
  const instancesOf = (id) => {
    const raw = getConfig().ext?.[id]?.instances
    if (!Array.isArray(raw)) return []
    const seen = new Set()
    const out = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const name = String(item.id ?? item.name ?? '').trim()
      if (!INSTANCE_RE.test(name) || seen.has(name)) continue
      seen.add(name)
      out.push({
        id: name,
        label: String(item.label ?? '').trim(),
        enabled: item.enabled !== false && !runtime.groups.blocked.has(instanceKey(id, name)),
        config: item.config && typeof item.config === 'object' ? item.config : {},
      })
    }
    return out
  }

  const hasModule = (id) => {
    if (live.has(id)) return true
    for (const rec of live.values()) if (rec.moduleId === id) return true
    return false
  }

  const routesAtRoot = (id) => builtinDefs.has(id) && !externalAdapter(builtinDefs.get(id))

  const healthListeners = new Set<() => void>()
  const probes = serviceHealth(
    live,
    getConfig,
    () => {
      runtime.healthRevision++
      bumpNavigation()
      for (const notify of healthListeners) notify()
    },
    join(storageRoot(), 'mappings', 'service-health.json'),
    (error) => log.warn('服务状态映射未保存', error),
    version,
  )
  function note(key, label, error) {
    const message = String(error && error.message ? error.message : error).slice(0, 500)
    const rec = live.get(key)
    if (rec) {
      if (rec.errors[0]?.label !== label || rec.errors[0]?.message !== message) bumpNavigation()
      rec.errors.unshift({ at: Date.now(), label, message })
      rec.errors.length = Math.min(rec.errors.length, 8)
    }
    log.warn(`模块「${key}」${label}出错：`, message)
  }

  function prepareDef(def) {
    return isSchema(def.config)
      ? {
          ...def,
          settings: schemaToSettings(def.config),
          defaults: schemaDefaults(def.config),
        }
      : def
  }

  function wanted(id, users) {
    if (!isEnabled(id) || (runtime.groups.blocked.has(id) && !instancesOf(id).some(item => item.enabled))) return null
    const builtin = builtinDefs.get(id)
    const user = isUserOn() && users.find((u) => u.id === id)
    if (user && !(builtin && modCfg(id).useBuiltin)) {
      return 'user'
    }
    return builtin ? 'builtin' : null
  }

  function clearInstanceSeen(id) {
    for (const key of [...instanceSeen.keys()]) {
      if (key === id || key.startsWith(`${id}@`)) instanceSeen.delete(key)
    }
  }

  return {
    ctx, core, getConfig, setConfig, logger, version, builtins, personaMemoryRuntime, deliverModule,
    chatLog, readGroups, writeGroups, insertInstance, saveScope, copyGroup, log, builtinDefs, devDir, roots,
    scanSources, importer, scanUser, fields, definitions, live, errors, routes, pages, services,
    hostContext, runtime, isAdapter, access, renderers, unbind, events, emit, emitAsync, claim, filter,
    filterSync, revisions, bumpNavigation, userSeen, instanceSeen, replacing, recentUpdates, report,
    scopes, network, coreModules, moving, paused, modCfg, isEnabled, isUserOn, installed,
    missingService, changes, inspected, installedDefinition, adapterCatalog, instancesOf, hasModule,
    routesAtRoot, healthListeners, probes, note, prepareDef, wanted, clearInstanceSeen,
  }
}

export type ModuleKernel = ReturnType<typeof createModuleState>
