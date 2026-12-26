import { safeMode } from '../../runtime/safe-mode.ts'
import { indexChatPolicies, rootPolicies } from './chat-policy.ts'
import { adapterChatPolicy } from '../../config/adapter-chat.ts'
import { normalizeSelection } from '../../config/chat-model.ts'
import { createGroupAccess } from './group-access.ts'
import { executingPlugin, runPlugin, runService } from '../context/execution.ts'
import { createRenderers } from '../context/renderer.ts'
import type { AddInstance } from '../../config/canvas/types.ts'
import type { CloneDefinition, CloneRequest, CloneSummary } from '../../config/canvas/clone.ts'
import { groupState, groupChanges, checkDirtyDependencies, nearestChat } from './groups.ts'
import { editTree, type TreeEdit } from '../../config/canvas/edit.ts'
import { packageName, type CanvasTree } from '../../config/canvas/tree.ts'
import { createImageProviders } from '../../service/image-providers.ts'
import { watchChanges } from '../../support/changes.ts'
import { moduleChanges } from './changes.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { rootSingleton } from '../../config/canvas/placement.ts'
import { changedInputs, reloadLines, shouldLogReload } from '../../support/log/dev-reload.ts'
import { dependencyEntries } from '../dependency-declaration.ts'
import { serviceScopes } from './service-scopes.ts'
import { bindApplication } from '../context/application.ts'
import { Context as RuntimeContext } from '../context/runtime.ts'
import { RegistrationConflict } from '../conflict.ts'
import { instanceSettings } from '../../config/plugin-settings.ts'
import { storageRoot } from '../../store/layout.ts'
import { observeService } from '../../service/observe.ts'
import { serviceHealth } from './service-health.ts'
import { ModuleRoutes } from './routes.ts'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  renameSync,
} from 'node:fs'
import { writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createPluginContext } from '../context/plugin-context.ts'
import { isSchema, Schema, schemaDefaults, schemaToSettings } from '../../config/shape/schema.ts'
import { h } from '../../message/element/element.ts'
;(globalThis as { h?: typeof h }).h ??= h
;(globalThis as { Schema?: typeof Schema }).Schema ??= Schema
import { readManifest, entryOf as entryOfManifest } from '../manifest.ts'
import { join, relative, resolve, isAbsolute, sep } from 'node:path'
import { dataDir, preparePluginPurge } from '../../store/index.ts'
import type { SettingsField } from '../../config/shape/schema.ts'
import { PERSONA_MEMORY_MODULE } from '../privileged.ts'

interface StartOptions {
  replaces?: any

  instance?: string
  [key: string]: any
}
type StopOptions = { quiet?: boolean; resetSource?: boolean }
type RemoveModuleOptions = Partial<Record<'purge', any>>

export * from '../loader.ts'
import { defaultSwitch, frameworkDefault, pluginSources } from './sources.ts'
import { panelEntry } from '../dev-repositories.ts'
import { createImporter } from '../importer.ts'
import { createPlugin } from '../scaffold.ts'
export * from '../governance.ts'
import {
  INSTANCE_RE,
  BUILTIN_DIR,
  API_VERSION,
  instanceKey,
  userDir,
  ID_RE,
  idDir,
} from '../loader.ts'
import type { ModuleDef, ModuleRecord, ModuleError, UserModule } from '../loader.ts'

export * from './util.ts'
import { createScheduler } from './scheduler.ts'
import { createApi } from './api.ts'
import {
  canRunWithSettings,
  settingsProblem,
  missingRequiredFields,
  normalizePluginEdit,
  PluginConfigError,
} from './settings.ts'
import type { BotScopeMatcher } from '../context/bot-scope.ts'
import { isObj, type RawConfig } from '../../config/state/shared.ts'
import { createDocs } from './docs.ts'
import { createModuleEvents } from './events.ts'
import { runCommandTool } from './command-tool.ts'
import { createContributions } from './contributions.ts'
import { createModuleCatalog } from './catalog.ts'
import { loadDefinition } from './definition.ts'
import { panelMetadata } from './panel-metadata.ts'
import { createAdapterCatalog } from './adapters.ts'
import { trackDependencies } from './dependencies.ts'
import { toolService } from '../tool-definition.ts'
import { ServiceError, ServiceRegistry } from '../../service/registry.ts'

export function createModules({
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
  copyGroup = undefined as ((request: CloneRequest, catalog: ReadonlyMap<string, CloneDefinition>) => CloneSummary) | undefined,
  isRunning = () => true,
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
  let groups = groupState(readGroups?.())
  const isAdapter = (id: string) =>
    (builtinDefs.get(id) ?? definitions.get(id) ?? installed.get(id)?.manifest)?.kind === 'adapter'
  let selectPolicy: ReturnType<typeof indexChatPolicies> | undefined
  const access = createGroupAccess({
    state: () => groups,
    config: getConfig,
    isAdapter,
    instanceOf: (platform, id) => core.adapters?.instanceOf?.(platform, id),
    bot: (platform, id) => core.bots?.get?.(id, platform),
  })
  const renderers = createRenderers(() => groups, live, message => log.warn(message))
  const unbind = core.pipeline && bindApplication(core.pipeline, hostContext, renderers)
  void hostContext.start().catch((error) => log.warn(String(error)))
  const events = createModuleEvents(note, access.allows)
  const { emit, emitAsync, claim, filter, filterSync } = events
  const revisions = new Map()

  let generation = 0

  let navigationRevisionCounter = 0
  const bumpNavigation = () => {
    navigationRevisionCounter++
  }
  const userSeen = new Map()

  const instanceSeen = new Map()
  let watching: ReturnType<typeof watchChanges>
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
  let disposed = false
  const scopes = serviceScopes(
    hostContext, services, () => groups,
    (available, owns) => trackDependencies(
      available, live, errors, stop, ids => scheduleSync(ids),
      error => log.warn(String(error)), key => !disposed && owns(key),
    ),
    error => log.warn(String(error)),
  )

  const network: import('../context/network-hook.ts').NetworkResolver = (rec, inherited) => {
    if (disposed || rec.stopped || live.get(rec.key) !== rec) throw Error('插件已停止：' + rec.key)
    const registry = scopes.get(rec.key).services
    const http = inherited ? registry.inherited('http') : registry.get('http')
    return http?.networkPolicy?.()
  }

  const coreModules = new Set(['chat-tools', 'image-recovery', ...rootPolicies.keys()])
  for (const [key, id] of rootPolicies) {
    const def = builtinDefs.get(id)
    if (def) builtinDefs.set(key, { ...def, id: key })
  }
  function needsRootPolicy(id: string) {
    if (!getConfig().canvasInitialized || !getConfig().modules?.[id] || getConfig().modules[id].removed)
      return false
    let scoped = false
    let rootCopy = false
    for (const [key, row] of groups.placement) {
      if (row.id !== id) continue
      if (row.ancestors.length) scoped = true
      else if (key === id) return false
      else rootCopy = true
    }
    if (rootCopy) return id === 'persona' && getConfig().modules[id].enabled !== false &&
      instancesOf(id).some(copy => copy.enabled && groups.placement.get(instanceKey(id, copy.id))?.ancestors.length === 0)
    return scoped
  }
  const externalAdapter = (def?: { id?: string; kind?: string }) =>
    def?.kind === 'adapter' && def.id !== sandboxAdapterId

  let frozen = groups.blocked
  const moving = new Map<string, symbol>()

  const paused = () => getConfig().enabled === false || !isRunning()
  const modCfg = (id: string) => {
    const builtin = builtinDefs.get(id)
    const config = getConfig()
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
    healthRevision++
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
        enabled: item.enabled !== false && !frozen.has(instanceKey(id, name)),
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
  let healthRevision = 0
  const probes = serviceHealth(
    live,
    getConfig,
    () => {
      healthRevision++
      bumpNavigation()
      for (const notify of healthListeners) notify()
    },
    join(storageRoot(), 'mappings', 'service-health.json'),
    (error) => log.warn('服务状态映射未保存', error),
    version,
  )
  const testedOnEnable = new WeakSet<ModuleRecord>()
  function testEnabledServices(before, after) {
    const enabled = (config, rec) =>
      config.modules?.[rec.moduleId]?.enabled !== false &&
      (!rec.instance ||
        config.ext?.[rec.moduleId]?.instances?.some(
          (item) => item.id === rec.instance && item.enabled !== false,
        ))
    for (const [id, rec] of live) {
      if (enabled(before, rec) || !enabled(after, rec) || testedOnEnable.has(rec)) continue
      if (!rec.exports?.testService && !rec.exports?.serviceReady) continue
      testedOnEnable.add(rec)
      void probes.test(id)
    }
  }
  async function healthUpdates(after: number, signal?: AbortSignal) {
    if (after === healthRevision && !disposed && !paused() && !signal?.aborted)
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          healthListeners.delete(done)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, 15000)
        healthListeners.add(done)
        signal?.addEventListener('abort', done, { once: true })
      })
    const entries: Record<string, Record<string, unknown>> | undefined =
      after === healthRevision
        ? undefined
        : Object.fromEntries(
            [...live.keys()].flatMap((id) => {
              const state = probes.state(id)
              return state
                ? [
                    [
                      id,
                      {
                        serviceState: state,
                        serviceError: probes.reason(id) || '',
                      },
                    ],
                  ]
                : []
            }),
          )
    if (entries) {
      for (const [id, panelRevision] of changes.revisions)
        entries[id] = { ...entries[id], panelRevision, panel: Boolean(panelFile(id)) }
    }
    return { revision: healthRevision, entries }
  }
  const {
    toolCatalog,
    toolOwner,
    registeredNames,
    registeredToolNames,
    publishedName,
    validateTools,
    buildTools,
    chatTools,
    toolCounts,
    promptBlocks,
    contextFor,
    addTurnReminder,
    clearTurnReminders,
    takeTurnReminders,
    rules,
    dshTools,
  } = createContributions(live, getConfig, rejectConflict, note, access.allows,
    key => groups.placement.get(key)?.uuid)
  const { status, summarizeModules } = createModuleCatalog({
    bots: () => core.bots?.list() ?? [],
    instanceOf: (platform, id) => core.adapters?.instanceOf?.(platform, id),
    registeredToolNames,
    publishedName,
    configured: id => !rootPolicies.has(id) && (id !== 'filter' || Boolean(getConfig().modules?.filter)),
    configError: access.error,
    installedDefinition,
    panelFile,
    serviceState: probes.state,
    serviceError: probes.reason,
    live,
    errors,
    routes,
    userSeen,
    installed,
    builtinDefs,
    discover: () => (watching ? [...installed.values()] : scanUser()),
    panelRevision: (id) => changes.revisions.get(id),
    modCfg,
    isCoreModule: (id) => coreModules.has(id),
    isUserOn,
    routesAtRoot,
    revision: () => navigationRevisionCounter,
    servicesOf: key => {
      const registry = scopes.get(key).services
      return registry.names().filter(name => registry.provider(name) === key)
    },
    commandsOf: (id) =>
      (core.pipeline?.list?.(undefined, id) ?? [])
        .filter((c) => c.module === id.split('@')[0])
        .map((c) => c.name),
  })
  const commands = () => core.pipeline?.list?.() ?? []

  const botScopeDisposers = new Set<(matcher?: BotScopeMatcher) => void>()
  const registerScopeDisposer = (fn: (matcher?: BotScopeMatcher) => void) => {
    botScopeDisposers.add(fn)
    return () => {
      botScopeDisposers.delete(fn)
    }
  }
  const disposeBotScopes = (matcher?: BotScopeMatcher) => {
    for (const fn of [...botScopeDisposers]) {
      try {
        fn(matcher)
      } catch {}
    }
  }
  const scheduler = createScheduler()
  const apiOf = createApi({
    scheduler,
    logger,
    core,
    chatLog,
    deliverModule,
    getConfig,
    setConfig,
    version,
    live,
    routes,
    subscribe: events.subscribe,
    allows: access.allows,
    builtinDefs,
    personaMemoryRuntime,
    isDisposed: () => disposed,
    note,
    cleanup,
    remove,
    exportsOf,
    hasModule,
    routesAtRoot,
    emit: (event, ...args) => emit(event, ...args),
    isEnabled,
    isUserOn,
    ctx,
    registerScopeDisposer,
    addTurnReminder,
  })
  const makeApi = (id: string, source: string, rec: ModuleRecord) => apiOf(id, source, rec)

  const pageDisposers = new Map<string, () => void>()
  function registerPage(rec: ModuleRecord, page: any, onRemove?: () => void) {
    const path = '/' + String(page?.path || '').replace(/^\/+/, '')
    if (path === '/')
      throw new Error('ctx.page 需要 path，例如 { path: "/sandbox", name: "聊天沙盒" }')
    const current = pages.get(path)
    if (current && current.id !== rec.key && live.has(current.id))
      throw new Error(`页面 ${path} 已经被模块「${current.id}」注册`)
    const prefix = rec.instance
      ? `/ext/${rec.moduleId}/i/${rec.instance}`
      : routesAtRoot(rec.moduleId)
        ? ''
        : `/ext/${rec.moduleId}`
    const item = {
      id: rec.key,
      moduleId: rec.moduleId,
      followConsoleNetwork: page.followConsoleNetwork === true,
      path,
      name: String(page.name || path),
      icon: String(page.icon || ''),
      order: Number(page.order) || 0,
      group: 'platform',
      url: /^https?:\/\//i.test(String(page.url || ''))
        ? String(page.url)
        : '/aurabot/api' + prefix + path,
    }
    pageDisposers.get(path)?.()
    pages.set(path, item)
    bumpNavigation()
    const removePage = () => {
      if (pages.get(path) === item) {
        pages.delete(path)
        pageDisposers.delete(path)
        remove(rec.offs, removePage)
        onRemove?.()
        bumpNavigation()
      }
    }
    pageDisposers.set(path, removePage)
    rec.offs.push(removePage)
    return removePage
  }

  function remove(list, item) {
    const i = list.indexOf(item)
    if (i >= 0) list.splice(i, 1)
  }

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

  function exportsOf(id, caller?: string) {
    const path = caller ? groups.placement.get(caller)?.ancestors ?? [] : []
    let selected: ModuleRecord | undefined
    let depth = -1
    for (const rec of live.values()) {
      if (rec.moduleId !== id && rec.key !== id) continue
      const source = groups.placement.get(rec.key)?.ancestors ?? []
      if (source.length < depth || (source.length === depth && rec.key !== id)) continue
      if (!source.every((group, index) => path[index] === group)) continue
      selected = rec
      depth = source.length
    }
    return selected?.exports ?? null
  }

  const pendingCleanups = new Set<Promise<void>>()
  const draining = new Map<string, Set<Promise<void>>>()
  async function drain(key: string) {
    while (draining.has(key)) await Promise.all(draining.get(key)!)
  }
  function cleanup(fn, key?: string) {
    const failed = (error) => log.warn('模块清理失败：', String(error?.message || error))
    try {
      const result = fn()
      if (result && typeof result.then === 'function') {
        const pending = Promise.resolve(result).then(() => {}, failed)
        pendingCleanups.add(pending)
        if (key) {
          if (!draining.has(key)) draining.set(key, new Set())
          draining.get(key)!.add(pending)
        }
        void pending.then(() => {
          pendingCleanups.delete(pending)
          if (key && draining.get(key)?.delete(pending) && !draining.get(key)!.size)
            draining.delete(key)
        })
      }
    } catch (error) {
      failed(error)
    }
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

  function awaitApply(rec: ModuleRecord, pending: Promise<any>) {
    const signal = rec.lifetime.signal
    return new Promise<any>((resolve, reject) => {
      const cancel = () => resolve(null)
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once: true })
      Promise.resolve(pending).then(value => {
        signal.removeEventListener('abort', cancel)
        if (signal.aborted) cleanup(() => value?.dispose?.(), rec.key)
        else resolve(value)
      }, error => {
        signal.removeEventListener('abort', cancel)
        reject(error)
      })
    })
  }

  async function start(def, source, extra: StartOptions = {}) {
    if (disposed || !isEnabled(def.id)) return null
    const id = def.id
    const instance = String(extra.instance || '').trim()
    if (
      !instance &&
      (modCfg(id).baseDisabled || modCfg(id).baseEnabled === false)
    )
      return null
    const key = instance ? instanceKey(id, instance) : id
    if (frozen.has(key)) return null
    if (draining.has(key)) {
      const revision = revisions.get(key)
      await drain(key)
      if (disposed || frozen.has(key) || !isEnabled(id) || revisions.get(key) !== revision) return null
      if (source === 'user' && !isUserOn()) return null
      if (instance && !instancesOf(id).some((item) => item.id === instance && item.enabled))
        return null
    }
    def = prepareDef(def)
    const rec: ModuleRecord = {
      key,
      moduleId: id,
      id,
      def,
      source,
      dir: source === 'builtin' ? def.packageDir || join(BUILTIN_DIR, id) : undefined,
      exports: null,
      network,
      lifetime: new AbortController(),
      offs: [],
      components: new Map(),
      tools: [],
      contexts: [],
      rules: [],
      dshTools: [],
      errors: [],
      startedAt: Date.now(),
      ...extra,
      instance: instance || undefined,
    }
    definitions.set(id, def)
    fields.set(id, def.settings || [])

    if (source === 'user' && !instance && def.defaults && typeof def.defaults === 'object') {
      const cur = getConfig().ext?.[id] || {}
      const missing = Object.keys(def.defaults).filter((k) => !(k in cur))
      if (missing.length)
        setConfig(
          {
            ...getConfig(),
            ext: {
              ...getConfig().ext,
              [id]: {
                ...Object.fromEntries(missing.map((k) => [k, def.defaults[k]])),
                ...cur,
              },
            },
          },
          id,
        )
    }
    live.set(key, rec)
    if (source !== 'builtin' || errors.get(key)?.source !== 'user') errors.delete(key)
    generation++
    try {
      const name = packageName(id)
      for (const other of live.values()) {
        if (other === rec || (def.reusable === true && other.def.reusable === true)) continue
        if (name === packageName(other.moduleId)) throw Error('插件 ' + name + ' 不支持多份配置')
      }
      const scope = scopes.get(key)
      const api = makeApi(id, source, rec)
      const rawConfig = api.settings()
      for (const [name, meta] of dependencyEntries(def.inject)) {
        if (meta.required && !scope.available.has(name))
          throw missingService(name)
      }

      const ctx = createPluginContext(api, {
        components: rec.components,
        record: rec,
        renderers,
        hostContext: scope.context,
        inRootGroup: !groups.placement.get(key)?.ancestors.length,
        dispatch: events.dispatch,
        bots: core.bots,
        bot: core.bot,
        Schema,
        h,
        pipeline: core.pipeline,
        commandTool: (session, name, args) =>
          runCommandTool(
            session,
            name,
            args,
            getConfig,
            buildTools,
            services.get('session-authority'),
          ),
        llm: core.llm,
        tts: core.tts,
        groupFilter: session => access.allows(key, session),
        subscriptionAccess: source === 'builtin' && id === 'subscriptions'
          ? (owner, input) => !rec.stopped && live.get(key) === rec &&
            access.allows(key, input) && access.allows(owner, input)
          : undefined,
        sessionFilter: def.kind !== 'adapter' && def.platforms?.length && !def.platforms.includes('*')
          ? session => def.platforms.includes(session.platform ?? session.bot?.platform)
          : undefined,
        startAdapter:
          core.adapters &&
          ((spec, config, signal) =>
            core.adapters.start(
              spec,
              config,
              signal,
              rec.key,
              def.kind === 'adapter' && modCfg(id).instanceBotIds?.includes(rec.key),
              { setInterval: ctx.setInterval },
            )),
        services: scope.services,
        registerPage: (page, onRemove) => registerPage(rec, page, onRemove),
        nativePreview:
          id === 'memory' && personaMemoryRuntime
            ? (read) => api.onDispose(personaMemoryRuntime.registerNativePreview(read))
            : undefined,
      })
      const config =
        def.kind !== 'adapter' && !instance
          ? new Proxy({} as Record<string, any>, {
              get(_target, prop) {
                return Reflect.get(ctx.config, prop)
              },
              has(_target, prop) {
                return Reflect.has(ctx.config, prop)
              },
              ownKeys() {
                return Reflect.ownKeys(ctx.config)
              },
              getOwnPropertyDescriptor(_target, prop) {
                const desc = Reflect.getOwnPropertyDescriptor(ctx.config, prop)
                return desc ? { ...desc, configurable: true } : undefined
              },
              set(_target, prop, value) {
                return Reflect.set(ctx.config, prop, value)
              },
              deleteProperty(_target, prop) {
                return Reflect.deleteProperty(ctx.config, prop)
              },
            })
          : rawConfig
      if (typeof def.apply !== 'function') throw new Error('模块没有 apply(ctx, config)')
      const r = runPlugin(rec, () => def.apply(ctx, config))
      const exports = (r && typeof r.then === 'function' ? await awaitApply(rec, r) : r) ?? {}
      if (disposed || rec.stopped || live.get(key) !== rec) {
        cleanup(() => exports?.dispose?.(), key)
        return null
      }
      rec.exports = exports
      if (rec.chatDefaults) selectPolicy = undefined
      validateTools(rec)
      const origin = source !== 'user'
        ? ''
        : installed.get(id)?.localDevelopment
          ? '（开发源码）'
          : existsSync(join(rec.dir, '.aurabot-source.json')) ? '（模块市场）' : '（自己写的）'
      log.info(
        `模块「${def.name || id}」${instance ? `实例 ${instance} ` : ''}${origin}已启动`,
      )
      bumpNavigation()
      emit('module/start', id, key)
      probes.initialize(key)
      if (source === 'builtin' && (id === 'database' || id === 'database-sqlite')) {
        testedOnEnable.add(rec)
        await probes.test(key)
      }
    } catch (error) {
      if (disposed || rec.stopped || live.get(key) !== rec) return null
      if (error instanceof RegistrationConflict) {
        rejectConflict(rec, error)
        return null
      }
      stop(key, { quiet: true })
      errors.set(key, {
        message: String(error && error.message ? error.message : error).slice(0, 800),
        at: Date.now(),
        source,
        startupFailed: true,
        invalidConfig: error instanceof PluginConfigError,
        adapter: def.kind === 'adapter',
        service: error instanceof ServiceError ? error : undefined,
      })
      if (error instanceof ServiceError ? !!readGroups && !error.readyWhenPresent : moving.has(key))
        disableAfterFailure(key, id, instance)
      bumpNavigation()
      log.warn(
        `模块「${def.name || id}」${instance ? `实例 ${instance} ` : ''}启动失败：`,
        error.message,
      )
    }
    return live.get(key)
  }

  function rejectConflict(rec: ModuleRecord, error: RegistrationConflict) {
    stop(rec.key, { quiet: true })
    errors.set(rec.key, {
      source: rec.source,
      at: Date.now(),
      message: error.message,
      startupFailed: true,
      conflictWith: error.owner,
    })
    if (replacing.has(rec.moduleId)) return
    if (moving.has(rec.key)) disableAfterFailure(rec.key, rec.id, rec.instance)
    else disableInstance(rec.id, rec.instance)
    bumpNavigation()
    log.warn(error.message)
  }

  function disableAfterFailure(key: string, id: string, instance?: string) {
    const error = errors.get(key)!
    error.disabledAfterFailure = true
    error.startupFailed = true
    delete error.service
    delete error.fallback
    moving.delete(key)
    disableInstance(id, instance)
  }

  function disableInstance(id: string, instance?: string) {
    if (rootPolicies.has(id)) return
    const cfg = getConfig()
    if (instance) {
      const own = cfg.ext[id]
      const instances = (own.instances as any[]).map((item) =>
        (item.id ?? item.name) === instance ? { ...item, enabled: false } : item,
      )
      setConfig({ ...cfg, ext: { ...cfg.ext, [id]: { ...own, instances } } })
    } else {
      const state = cfg.modules?.[id]
      const off = typeof state?.baseEnabled === 'boolean' || instancesOf(id).length
        ? { baseEnabled: false }
        : { enabled: false }
      setConfig({
        ...cfg,
        modules: { ...cfg.modules, [id]: { ...state, ...off } },
      })
    }
  }

  function stop(key, { quiet = false }: StopOptions = {}) {
    revisions.set(key, (revisions.get(key) || 0) + 1)
    const rec = live.get(key)
    if (!rec) return false
    live.delete(key)
    if (rec.chatDefaults) selectPolicy = undefined
    generation++
    bumpNavigation()
    rec.stopped = true
    rec.lifetime.abort()
    routes.removeOwner(key)
    clearTurnReminders(undefined, key)
    rec.cleaning = true
    try {
      for (const off of rec.offs.splice(0).reverse()) cleanup(off, key)
      cleanup(() => rec.exports?.dispose?.(), key)
    } finally {
      rec.cleaning = false
    }
    rec.exports = null
    if (rec.dshTools.length) core.bridge?.refresh()
    if (!quiet) {
      log.info(
        `模块「${rec.def.name || rec.id}」${rec.instance ? `实例 ${rec.instance} ` : ''}已停下`,
      )
      emit('module/stop', rec.id, key)
    }
    return true
  }

  function stopModule(id, options: StopOptions = {}) {
    if (options.resetSource) {
      userSeen.delete(id)
      clearInstanceSeen(id)
      inspected.delete(id)
    }
    const keys = [
      id,
      ...[...live.keys()].filter((key) => key !== id && live.get(key)?.moduleId === id),
    ]
    let stopped = false
    for (const key of keys) if (stop(key, options)) stopped = true
    return stopped
  }

  async function startUser(u, instance = '') {
    if (disposed) return null
    const key = instance ? instanceKey(u.id, instance) : u.id
    const revision = revisions.get(key) || 0
    const stillWanted = () => {
      const base =
        installed.get(u.id)?.file === u.file && existsSync(u.file) && wanted(u.id, [u]) === 'user'
      if (!base || !instance) return base
      return instancesOf(u.id).some((item) => item.id === instance && item.enabled)
    }
    let def
    let stamp = ''
    try {
      const imported = await loadDefinition(importer, u)
      def = imported.def
      stamp = imported.stamp
      if (disposed || (revisions.get(key) || 0) !== revision) return null
      if (!stillWanted()) {
        resyncRequested = true
        return null
      }
    } catch (error) {
      if (disposed || (revisions.get(key) || 0) !== revision) return null
      if (!stillWanted()) {
        resyncRequested = true
        return null
      }
      errors.set(key, {
        message: String(error.message || error).slice(0, 800),
        at: Date.now(),
        source: 'user',
        fallback: builtinDefs.has(u.id),
      })
      bumpNavigation()
      log.warn(`模块「${key}」加载失败：`, error.message)
      userSeen.set(u.id, { ...u, stamp: importer.stamp(u) })
      if (moving.has(key)) disableAfterFailure(key, u.id, instance)
      return null
    }
    inspected.set(u.id, { def: prepareDef(def), file: u.file, stamp })
    userSeen.set(u.id, { ...u, stamp })

    const b = builtinDefs.get(u.id)
    const extra: Record<string, any> = { dir: u.dir }
    if (instance) extra.instance = instance
    if (b) {
      extra.replaces = b.version
      const m = modCfg(u.id)
      if (!m.forkedFrom)
        setConfig({
          ...getConfig(),
          modules: {
            ...getConfig().modules,
            [u.id]: { ...m, forkedFrom: b.version || version },
          },
        })
    }

    if (disposed || (revisions.get(key) || 0) !== revision) return null
    if (!stillWanted()) {
      resyncRequested = true
      return null
    }
    return start(def, 'user', extra)
  }

  function wanted(id, users) {
    if (!isEnabled(id) || (frozen.has(id) && !instancesOf(id).some(item => item.enabled))) return null
    const builtin = builtinDefs.get(id)
    const user = isUserOn() && users.find((u) => u.id === id)
    if (user && !(builtin && modCfg(id).useBuiltin)) {
      return 'user'
    }
    return builtin ? 'builtin' : null
  }

  function boot() {
    if (disposed) return Promise.resolve()
    if (paused()) return sync()
    const users = isUserOn() ? scanUser() : []

    return (async () => {
      for (const id of ['hook', 'http']) {
        if (wanted(id, users) !== 'builtin') continue
        await start(builtinDefs.get(id), 'builtin')
        if (disposed || paused()) return
        if (id === 'http') await syncInstances(id, users)
      }
      if (disposed || paused()) return
      const starting = []
      for (const id of rootPolicies.keys())
        if (wanted(id, users) === 'builtin') starting.push(start(builtinDefs.get(id), 'builtin'))
      for (const def of builtins) {
        if (def.id === 'hook' || def.id === 'http' || wanted(def.id, users) !== 'builtin') continue
        if (
          dependencyEntries(def.inject).some(
            ([name, meta]) => meta.required && !scopes.get(def.id).available.has(name),
          )
        )
          continue
        starting.push(start(def, 'builtin'))
      }
      await Promise.all(starting)
      if (disposed || paused()) return
      globalThis.aurabot = {
        version,
        apiVersion: API_VERSION,
        modules: publicHandle,
        Schema,
        h,
      }
      installDocs()
      await sync()
      if (disposed || paused()) return
      startWatching()
    })().catch((error) => log.error('加载自己写的模块出错：', error.message))
  }

  function startWatching() {
    if (watching) return
    for (const dir of roots) mkdirSync(dir, { recursive: true })
    watching = watchChanges(
      roots,
      async (files) => {
        if (disposed || paused()) return
        const ids = changes.targets(files)
        if (!ids || ids.size) await scheduleSync(ids)
      },
      (message) => log.warn(message),
    )
  }

  async function replaceSource(u, seen, records: ModuleRecord[]) {
    const id = u.id
    const began = Date.now()
    const previous = records[0].def
    const wantedNow = () => !disposed && wanted(id, [u]) === 'user' && existsSync(u.file)
    let released = false
    let failed = false
    let stamp = importer.stamp(u)
    const activate = async (def: ModuleDef) => {
      for (const rec of records) {
        if (!wantedNow()) return false
        if (
          rec.instance &&
          (!def.reusable ||
            !instancesOf(id).some((item) => item.id === rec.instance && item.enabled))
        )
          continue
        if (
          !(await start(def, 'user', {
            dir: u.dir,
            instance: rec.instance,
            replaces: rec.replaces,
          }))
        )
          return false
      }
      return true
    }
    const release = async () => {
      stopModule(id, { quiet: true })
      await Promise.all(records.map((rec) => drain(rec.key)))
    }
    replacing.add(id)
    try {
      if (u.manifest && !readManifest(u.dir, { id }).manifest) throw Error('package.json 无效')
      const imported = await loadDefinition(importer, u)
      stamp = imported.stamp
      if (!wantedNow() || records.some((rec) => live.get(rec.key) !== rec)) return
      const def = prepareDef(imported.def)
      for (const [name, meta] of dependencyEntries(def.inject))
        if (meta.required && records.some(rec => !scopes.get(rec.key).available.has(name))) throw missingService(name)
      for (const rec of records) {
        const input = instanceSettings(getConfig().ext?.[id], def.settings || [], rec.instance)
        const problem = settingsProblem(def, input)
        if (problem) {
          const scope = rec.instance ? '实例「' + rec.instance + '」' : ''
          throw new PluginConfigError(scope + '新版配置不完整或无效。' + problem)
        }
      }
      released = true
      await release()
      if (!(await activate(def))) {
        const error = records.map((rec) => errors.get(rec.key)).find(Boolean)
        throw Error(error?.message || '启动被中断')
      }
      inspected.set(id, { def, file: u.file, stamp })
      definitions.set(id, def)
      errors.delete(id)
    } catch (error) {
      failed = true
      if (!released) stamp = importer.stamp(u)
      if (released) await release()
      if (!wantedNow()) return
      const restored = !released || (await activate(previous))
      const message = `热重载失败，${restored ? '沿用旧版本' : '旧版本恢复失败'}：${error.message}`
      errors.set(id, { source: 'user', at: Date.now(), message: message.slice(0, 800) })
      bumpNavigation()
      log.warn(`插件 ${id} ${message}`)
    } finally {
      replacing.delete(id)
      if (wantedNow()) {
        const files = new Map<string, string>()
        const latest = importer.stamp(u, files)
        userSeen.set(id, { ...u, stamp, files })
        const paths = seen.files ? changedInputs(seen.files, files) : []
        report(
          id,
          `插件 ${id} 热重载${failed ? '失败' : '完成'}`,
          (paths.length ? paths : [u.file]).map((file) =>
            relative(u.developmentRoot || userDir(), file),
          ),
          began,
          failed,
        )
        if (latest !== stamp) resyncRequested = true
      }
    }
  }

  let syncing = null
  let resyncRequested = false
  let knownPackages = ''
  async function syncPass(selection: Set<string> | null) {
    if (!selection) {
      const next = scanSources()
      const directories = new Set([...next.values()].map((source) => source.dir))
      for (const [id, source] of installed) {
        const candidate = next.get(id)
        if (
          source.localDevelopment &&
          source.manifest &&
          !candidate?.localDevelopment &&
          !directories.has(source.dir) &&
          existsSync(String(source.file)) &&
          existsSync(join(source.dir, 'package.json')) &&
          !readManifest(source.dir).manifest
        ) {
          next.set(id, source)
          continue
        }
        if (
          candidate &&
          candidate.dir !== source.dir &&
          (source.localDevelopment || candidate.localDevelopment)
        ) {
          stopModule(id, { quiet: true, resetSource: true })
          definitions.delete(id)
          for (const key of errors.keys())
            if (key === id || key.startsWith(id + '@')) errors.delete(key)
        }
      }
      for (const id of inspected.keys()) if (!next.has(id)) inspected.delete(id)
      installed.clear()
      for (const [id, source] of next) installed.set(id, source)
      const inventory = JSON.stringify([...next].map(([id, source]) => [id, source.dir]).sort())
      if (inventory !== knownPackages) {
        knownPackages = inventory
        bumpNavigation()
      }
      changes.index()
    }
    const users = isUserOn() ? [...installed.values()] : []
    const ids =
      selection ??
      new Set([
        ...builtinDefs.keys(),
        ...users.map((u) => u.id),
        ...[...live.values()].map((rec) => rec.moduleId),
      ])
    async function reconcile(id: string) {
      if (disposed || resyncRequested) return
      const want = wanted(id, users)
      const rec = live.get(id)
      const u = users.find((x) => x.id === id)
      if (!want) {
        if (hasModule(id)) stopModule(id)
        userSeen.delete(id)
        definitions.delete(id)
        const cached = inspected.get(id)
        if (cached && (!u || u.file !== cached.file || importer.stamp(u) !== cached.stamp))
          inspected.delete(id)
        for (const key of errors.keys())
          if ((key === id || key.startsWith(id + '@')) && !errors.get(key)?.conflictWith && !errors.get(key)?.disabledAfterFailure)
            errors.delete(key)
        if (u && isUserOn() && !modCfg(id).removed && !inspected.has(id)) {
          inspected.set(id, { def: panelMetadata(u), file: u.file, stamp: importer.stamp(u) })
        }
        const def = installedDefinition(id, u)
        fields.set(id, (def.settings ?? []) as SettingsField[])
        return
      }
      const prior = userSeen.get(id)
      if (
        want === 'user' &&
        prior &&
        hasModule(id) &&
        (prior.file !== u.file || prior.stamp !== importer.stamp(u))
      ) {
        const records = [...live.values()].filter(
          (item) => item.moduleId === id && item.source === 'user',
        )
        if (records.length) {
          await replaceSource(u, prior, records)
          return
        }
      }
      if (frozen.has(id) || modCfg(id).baseDisabled || modCfg(id).baseEnabled === false) {
        let def = want === 'builtin' ? builtinDefs.get(id) : definitions.get(id)
        if (want === 'user' && u && (!def || userSeen.get(id)?.stamp !== importer.stamp(u))) {
          try {
            const imported = await loadDefinition(importer, u)
            def = prepareDef(imported.def)
            definitions.set(id, def)
            if (isSchema(def.config)) fields.set(id, schemaToSettings(def.config))
            else if (u.manifest) fields.set(id, u.manifest.settings)
            userSeen.set(id, { ...u, stamp: imported.stamp })
            clearInstanceSeen(id)
          } catch (error) {
            stopModule(id, { quiet: true })
            errors.set(id, {
              source: 'user',
              at: Date.now(),
              message: String(error.message || error),
            })
            return
          }
        }
        if (rec) stop(id, { quiet: true })
        if (!errors.get(id)?.disabledAfterFailure) errors.delete(id)
        await syncInstances(id, users)
        return
      }
      if (errors.get(id)?.disabledAfterFailure) {
        errors.delete(id)
        if (!hasModule(id)) userSeen.delete(id)
      }
      const resumeBase = !rec && [...live.values()].some(item =>
        item.moduleId === id && item.source === want && item.instance)
      if (want === 'builtin') {
        if (rec && rec.source === 'builtin') {
          await syncInstances(id, users)
          return
        }
        if (errors.get(id)?.source === 'builtin' && !rec && !scopes.get(id).dependencies.ready(id)) {
          if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
          return
        }
        if (!resumeBase && hasModule(id)) stopModule(id)
        await start(builtinDefs.get(id), 'builtin')
        await syncInstances(id, users)
        return
      }

      const seen = userSeen.get(id)
      const changed = !seen || seen.file !== u.file || seen.stamp !== importer.stamp(u)
      if (rec && rec.source === 'user' && !changed) {
        await syncInstances(id, users)
        return
      }
      if (resumeBase && !changed && !errors.has(id)) {
        await startUser(u)
        await syncInstances(id, users)
        return
      }
      if (!changed && !scopes.get(id).dependencies.ready(id) && (!rec || rec.fallback)) {
        if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
        return
      }

      if (hasModule(id)) stopModule(id, { quiet: true })
      clearInstanceSeen(id)
      if (seen && changed && !devDir) log.info(`模块「${id}」文件改了，重新加载`)
      const began = Date.now()
      const revision = revisions.get(id) || 0
      const ok = await startUser(u)
      if (disposed) return
      const current = userSeen.get(id)
      if (devDir && current && current !== seen && (revisions.get(id) || 0) === revision) {
        const files = new Map<string, string>()
        importer.stamp(u, files)
        current.files = files
        if (seen && changed) {
          const paths = seen.files ? changedInputs(seen.files, files) : []
          if (!paths.length) paths.push(u.file)
          const root = u.developmentRoot || userDir()
          report(
            id,
            `插件 ${id} 热重载${ok ? '完成' : '失败'}`,
            paths.map((file) => relative(root, file)),
            began,
            !ok,
          )
        }
      }

      if (resyncRequested) return
      if ((revisions.get(id) || 0) !== revision) {
        if (errors.get(id)?.invalidConfig) await syncInstances(id, users)
        return
      }

      if (
        !ok &&
        builtinDefs.has(id) &&
        !errors.get(id)?.service &&
        !errors.get(id)?.invalidConfig
      ) {
        await start(builtinDefs.get(id), 'builtin')
        const back = live.get(id)
        if (back) {
          back.fallback = true
          log.warn(`模块「${id}」：你的版本没加载成功，先用内置的`)
        }
      }
      await syncInstances(id, users)
    }

    const parallel: string[] = []
    for (const id of ['hook', 'http']) if (ids.has(id)) await reconcile(id)
    const restoreDefaults: string[] = []
    for (const [key, id] of rootPolicies) {
      if (!builtinDefs.has(key) || (!ids.has(key) && !ids.has(id))) continue
      if (isEnabled(key)) restoreDefaults.push(key)
      else await reconcile(key)
    }
    for (const id of ids) {
      if (id === 'hook' || id === 'http' || rootPolicies.has(id)) continue
      const def = live.get(id)?.def
      if (
        selection &&
        def &&
        def.kind !== 'service' &&
        !dependencyEntries(def.inject).length &&
        installed.has(id)
      )
        parallel.push(id)
      else await reconcile(id)
    }
    await Promise.all(parallel.map(reconcile))
    for (const key of restoreDefaults) await reconcile(key)
    if (selection) return
    for (const id of [...userSeen.keys()])
      if (!users.some((u) => u.id === id)) {
        userSeen.delete(id)
        if (errors.get(id)?.source === 'user') errors.delete(id)
        bumpNavigation()
      }
  }

  function clearInstanceSeen(id) {
    for (const key of [...instanceSeen.keys()]) {
      if (key === id || key.startsWith(`${id}@`)) instanceSeen.delete(key)
    }
  }

  async function syncInstances(id, users) {
    const rec = live.get(id)
    const def = rec?.def || definitions.get(id) || builtinDefs.get(id)
    const u = users.find((x) => x.id === id)
    const source = rec?.source ?? wanted(id, users)
    const reusable =
      source === 'user' ? Boolean(def?.reusable ?? u?.manifest?.reusable) : Boolean(def?.reusable)
    const enabledInstances =
      reusable && isEnabled(id) && source ? instancesOf(id).filter((item) => item.enabled) : []
    for (const key of errors.keys()) {
      if (
        key.startsWith(id + '@') &&
        !instancesOf(id).some((item) => item.enabled && instanceKey(id, item.id) === key)
      ) {
        if (
          (!errors.get(key)?.conflictWith && !errors.get(key)?.disabledAfterFailure) ||
          !instancesOf(id).some((item) => instanceKey(id, item.id) === key)
        )
          errors.delete(key)
        instanceSeen.delete(key)
      }
    }

    for (const key of [...live.keys()]) {
      const running = live.get(key)
      if (!running || key === id || running.moduleId !== id) continue
      if (enabledInstances.some((item) => instanceKey(id, item.id) === key)) continue
      stop(key, { quiet: true })
      instanceSeen.delete(key)
      errors.delete(key)
      log.info(`模块「${id}」实例 ${running.instance} 已按配置移除`)
    }

    for (const item of enabledInstances) {
      if (disposed || resyncRequested) return
      const key = instanceKey(id, item.id)
      const snapshot = JSON.stringify(
        instanceSettings(getConfig().ext?.[id], fields.get(id) || def?.settings || [], item.id),
      )
      const running = live.get(key)
      if (running && running.source === source && instanceSeen.get(key) === snapshot) continue
      if (
        !running &&
        errors.get(key)?.service &&
        !scopes.get(key).dependencies.ready(key) &&
        instanceSeen.get(key) === snapshot
      )
        continue
      if (running) stop(key, { quiet: true })
      errors.delete(key)
      const started =
        source === 'builtin'
          ? await start(def, 'builtin', { instance: item.id })
          : await startUser(u, item.id)
      if (started || errors.get(key)?.service || errors.get(key)?.invalidConfig) {
        instanceSeen.set(key, snapshot)
      } else if (!errors.has(key)) {
        instanceSeen.delete(key)
      }
    }
  }

  function stopDisabled() {
    if (paused()) {
      for (const notify of healthListeners) notify()
      watching?.close()
      watching = undefined
      if (globalThis.aurabot?.modules === publicHandle) delete globalThis.aurabot

      for (const key of [...live.keys()].reverse()) stop(key, { quiet: true })
      userSeen.clear()
      instanceSeen.clear()
      errors.clear()
      return
    }
    for (const [key, rec] of live) {
      if (
        frozen.has(key) ||
        !isEnabled(rec.moduleId) ||
        (!rec.instance &&
          (modCfg(rec.moduleId).baseDisabled || modCfg(rec.moduleId).baseEnabled === false)) ||
        (rec.source === 'user' && !isUserOn())
      ) {
        stop(key)
        userSeen.delete(rec.moduleId)
        instanceSeen.delete(key)
      }
    }
  }

  let pendingIds: Set<string> | null = new Set()
  const restart = new Set<string>()
  function scheduleSync(ids: Set<string> | null, force: string[] = []): Promise<void> {
    if (disposed) return Promise.resolve()
    if (!ids) pendingIds = null
    else for (const id of ids) pendingIds?.add(id)
    for (const key of force) restart.add(key)
    if (syncing) return syncing
    syncing = Promise.resolve().then(async () => {
      try {
        while (!disposed && (!pendingIds || pendingIds.size)) {
          const batch = pendingIds
          pendingIds = new Set()
          resyncRequested = false
          for (const key of restart) {
            if (key.includes('@')) {
              stop(key, { quiet: true })
              instanceSeen.delete(key)
            } else {
              stopModule(key, { quiet: true })
              clearInstanceSeen(key)
              userSeen.delete(key)
            }
            errors.delete(key)
          }
          restart.clear()
          await syncPass(batch)

          await Promise.all(
            [...draining.keys()].filter((key) => !batch || batch.has(key.split('@')[0])).map(drain),
          )
          if (resyncRequested) pendingIds = null
        }
      } finally {
        syncing = null
      }
    })
    return syncing
  }
  function sync() {
    if (paused()) stopDisabled()
    return scheduleSync(null)
  }

  function prepareChange(keys: Iterable<string>) {
    for (const key of keys) {
      stop(key, { quiet: true })
      if (!key.includes('@') && !hasModule(key)) userSeen.delete(key)
      instanceSeen.delete(key)
    }
  }

  async function applyGroups(next: ReturnType<typeof groupState>, prepared = new Set<string>()) {
    const changes = groupChanges(groups, next)
    prepareChange([...changes.keys()].filter(key => !prepared.has(key)))
    groups = next
    selectPolicy = undefined
    frozen = next.blocked
    scopes.prune()
    const affected = new Set([...changes.keys(), ...prepared])
    const ids = new Set<string>()
    const operation = Symbol()
    for (const key of affected) {
      const item = next.placement.get(key)
      if (!item) continue
      ids.add(item.id)
      if (!frozen.has(key)) moving.set(key, operation)
      else moving.delete(key)
    }
    bumpNavigation()
    if (!ids.size) return
    try {
      await scheduleSync(ids)
      for (const key of affected) {
        if (disposed || moving.get(key) !== operation || live.has(key)) continue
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
    if (disposed || !readGroups || !writeGroups) throw Error('分组管理不可用')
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
    if (disposed || !readGroups) throw Error('分组管理不可用')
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
    if (disposed || !readGroups || !insertInstance) throw Error('分组管理不可用')
    if ((!builtinDefs.has(moduleId) && !installed.has(moduleId)) || modCfg(moduleId).removed ||
        coreModules.has(moduleId) || moduleId === 'gallery' ||
        (rootSingleton(moduleId) && readGroups().rootId !== groupId))
      throw Error('此插件不可添加')
    const adapter = moduleId !== sandboxAdapterId && installedDefinition(moduleId, installed.get(moduleId)).kind === 'adapter'
    const wasInternal = !modCfg(moduleId).configured && live.has(moduleId)
    const uuid = insertInstance({ moduleId, groupId, revision, adapter }, isReusable)
    if (wasInternal) stop(moduleId, { quiet: true })
    groups = groupState(readGroups())
    selectPolicy = undefined
    frozen = groups.blocked
    bumpNavigation()
    if (wasInternal || moduleId === 'llm' || moduleId === 'persona')
      await scheduleSync(new Set([moduleId]))
    return uuid
  }

  function cloneGroup(request: CloneRequest) {
    if (disposed || !readGroups || !copyGroup) throw Error('分组管理不可用')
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
      groups = groupState(readGroups())
      frozen = groups.blocked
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

  function dispose() {
    if (disposed) return
    disposed = true
    for (const notify of healthListeners) notify()
    events.close()
    watching?.close()
    for (const id of [...live.keys()].reverse()) stop(id, { quiet: true })
    unbind?.()
    scopes.dispose()
    cleanup(() => hostContext.stop())
    importer.dispose()
    routes.clear()

    if (globalThis.aurabot?.modules === publicHandle) delete globalThis.aurabot
  }

  async function shutdown() {
    dispose()

    try {
      await syncing
    } finally {
      while (pendingCleanups.size) await Promise.all(pendingCleanups)
    }
  }

  const builtinOff = () =>
    new Set([...builtinDefs.keys()].filter((id) => live.get(id)?.source !== 'builtin'))

  function capabilitiesOf(id) {
    const key = String(id || '')
    if (!ID_RE.test(key)) return []
    const builtin = builtinDefs.get(key)
    const bundled = builtin && (builtin.packageDir || join(BUILTIN_DIR, key))
    const running = live.get(key)
    const locations = running?.dir
      ? [running.dir]
      : modCfg(key).useBuiltin
        ? [bundled]
        : [idDir(key), bundled]
    for (const dir of locations) {
      if (!dir || !existsSync(dir)) continue
      const { manifest } = readManifest(dir, { id: key })
      if (manifest) return manifest.capabilities
    }
    return []
  }

  function inside(root, file) {
    const rel = relative(resolve(root), resolve(file))
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
  }

  function panelFile(id: string, rec = live.get(id), source = installed.get(id)) {
    if (modCfg(id).removed) return ''
    const builtin = builtinDefs.get(id)
    const fromUser = rec
      ? rec.source === 'user'
      : source && !(builtin && (modCfg(id).useBuiltin || !isUserOn()))
    if (fromUser && (!isUserOn() || source?.single)) return ''
    const def = rec?.def ?? installedDefinition(id, source)
    const root =
      rec?.dir ||
      (fromUser ? source?.dir : builtin?.packageDir || (builtin && join(BUILTIN_DIR, id)))
    if (typeof def.panel === 'function') return def.panel
    if (!root) return ''
    if (fromUser && source?.localDevelopment && isUserOn()) {
      const entry = panelEntry(root)
      if (entry) return entry
    }
    if (!def.panel) return ''
    try {
      const base = realpathSync(root)
      const file = realpathSync(
        resolve(base, typeof def.panel === 'string' ? def.panel : 'panel.js'),
      )
      return inside(base, file) && statSync(file).isFile() ? file : ''
    } catch {
      return ''
    }
  }
  function panelSource(id) {
    const file = panelFile(id)
    if (typeof file === 'function') return 'return (' + file.toString() + ')(React, h, ui, call)'
    if (file && file.endsWith('.ts') && installed.get(id)?.localDevelopment)
      return changes.panel(id, file)
    return file ? readFileSync(file, 'utf8') : null
  }

  async function removeModule(id, { purge = false }: RemoveModuleOptions = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, message: 'id 不对' }
    if (builtinDefs.get(id)?.kind === 'adapter')
      return {
        ok: false,
        message: '内置适配器随框架提供，请在机器人页面删除对应实例',
      }

    if (installed.get(id)?.localDevelopment)
      return { ok: false, message: '开发插件请在项目的 plugins 目录中管理源码。' }
    const singleName = existsSync(join(userDir(), `${id}.js`))
      ? `${id}.js`
      : existsSync(join(userDir(), `${id}.mjs`))
        ? `${id}.mjs`
        : ''
    if (singleName) {
      const singleFile = join(userDir(), singleName)
      const trashDir = join(userDir(), '.trash')
      mkdirSync(trashDir, { recursive: true })
      const folder = `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
      stopModule(id)
      try {
        mkdirSync(join(trashDir, folder), { recursive: true })
        renameSync(singleFile, join(trashDir, folder, singleName))
        const scriptsMetaFile = join(userDir(), '.aurabot-scripts.json')
        if (existsSync(scriptsMetaFile)) {
          try {
            const meta = JSON.parse(readFileSync(scriptsMetaFile, 'utf8'))
            if (meta && typeof meta === 'object' && id in meta) {
              delete meta[id]
              writeFileSync(scriptsMetaFile, JSON.stringify(meta, null, 2) + '\n', 'utf8')
            }
          } catch {}
        }
        log.info(`已卸载单文件插件「${id}」，源码归档到 modules/.trash/${folder}`)
        if (purge) {
          const clearData = preparePluginPurge(id)
          const cfg = getConfig()
          const { [id]: _ext, ...ext } = cfg.ext || {}
          const { [id]: _mod, ...modules } = cfg.modules || {}
          setConfig({ ...cfg, ext, modules })
          clearData()
        }
      } finally {
        await sync()
      }
      const dataStatus = purge ? '数据和设置已清除' : '数据和设置已保留'
      return {
        ok: true,
        archive: `modules/.trash/${folder}`,
        message: `删掉了，源码已移到 modules/.trash/${folder}。${dataStatus}。`,
      }
    }
    const dir = idDir(id)
    if (!inside(userDir(), dir)) return { ok: false, message: 'id 不对' }
    if (!existsSync(dir)) return { ok: false, message: `modules/${id} 不存在` }
    if (!lstatSync(dir).isDirectory()) return { ok: false, message: `modules/${id} 不是文件夹` }
    const trash = join(userDir(), '.trash')
    mkdirSync(trash, { recursive: true })
    if (!lstatSync(trash).isDirectory())
      return { ok: false, message: 'modules/.trash 不是文件夹，没法归档' }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const folder = `${id.replaceAll('/', '__')}-${stamp}-${randomUUID().slice(0, 8)}`
    const archive = `modules/.trash/${folder}`
    stopModule(id)
    try {
      renameSync(dir, join(trash, folder))
      log.info(`已卸载插件「${id}」，源码归档到 ${archive}`)
      if (purge) {
        const clearData = preparePluginPurge(id)
        const cfg = getConfig()
        const { [id]: _ext, ...ext } = cfg.ext || {}
        const { [id]: _mod, ...modules } = cfg.modules || {}
        setConfig({ ...cfg, ext, modules })
        clearData()
      }
    } finally {
      await sync()
    }
    const dataStatus = purge ? '数据和设置已清除' : '数据和设置已保留'
    const fallback = builtinDefs.has(id) ? '内置版本会继续运行。' : ''
    return {
      ok: true,
      archive,
      message: `删掉了，源码和本地改动已移到 ${archive}。${dataStatus}。${fallback}`,
    }
  }

  let migrating = false
  async function switchDatabase(from: string, to: string) {
    if (migrating) throw Error('正在迁移数据库。')
    const active = () => services.provider('database-backend')
    if (active() !== from || !from || to === from) throw Error('当前数据库已经改变，请刷新。')
    migrating = true
    try {
      const source = isUserOn() && scanUser().find((entry) => entry.id === to)
      const def = source ? (await loadDefinition(importer, source)).def : builtinDefs.get(to)
      if (typeof def?.openDatabaseBackend !== 'function')
        throw Error('目标插件未安装或版本不支持迁移。')
      const dir = dataDir('modules-data', to)
      const backend = await def.openDatabaseBackend({
        dataDir: (...parts: string[]) => join(dir, ...parts),
      })
      const manager = exportsOf('database')
      if (active() !== from || !manager?.migrate) throw Error('数据库服务尚未就绪。')
      const select = (a: string, b: string) => {
        const cfg = getConfig()
        setConfig({
          ...cfg,
          modules: {
            ...cfg.modules,
            [a]: { ...cfg.modules?.[a], enabled: false },
            [b]: { ...cfg.modules?.[b], enabled: true },
          },
        })
      }
      const unlock = await manager.migrate(backend)
      try {
        select(from, to)
        await sync()
        if (active() !== to || !services.has('database')) throw Error('新数据库启动失败。')
      } catch (error) {
        unlock()
        select(to, from)
        await sync()
        throw error
      }
    } finally {
      migrating = false
    }
  }

  const builtinInventory = () =>
    [...builtinDefs.values()]
      .filter((def) => !coreModules.has(def.id))
      .map((def) => ({
        id: def.id,
        name: def.name || def.id,
        description: def.description || '',
        version: def.version || version,
        builtin: true,
        installed: !modCfg(def.id).removed,
        category: 'builtin',
        kind: def.kind || 'plugin',
      }))

  async function setBuiltinInstalled(id: string, installed: boolean, purge: boolean) {
    if (!installed && builtinDefs.get(id)?.kind === 'adapter')
      return {
        ok: false,
        message: '内置适配器随框架提供，请在机器人页面删除对应实例',
      }
    if (!builtinDefs.has(id) || coreModules.has(id))
      return { ok: false, message: '不能更改此内核功能' }
    if (scanUser().some((entry) => entry.id === id))
      return { ok: false, message: '请先卸载同名的外部插件' }
    if (Boolean(modCfg(id).removed) === !installed) return { ok: true, message: '安装状态已同步' }
    const cfg = getConfig()
    const clearData = !installed && purge ? preparePluginPurge(id) : undefined
    const item = !installed && purge ? {} : cfg.modules?.[id]
    const ext = { ...cfg.ext }
    if (!installed && purge) delete ext[id]
    if (!installed) stopModule(id)
    setConfig({
      ...cfg,
      ext,
      modules: {
        ...cfg.modules,
        [id]: { ...item, enabled: false, removed: !installed },
      },
    })
    bumpNavigation()
    await sync()
    clearData?.()
    const message = (installed ? '已重新安装' : '已卸载') + '内置插件「' + id + '」'
    log.info(message)
    return { ok: true, message }
  }

  const { installDocs, promptFor } = createDocs({ userDir, version })

  const publicHandle = {
    use: exportsOf,
    has: hasModule,
    list: () => status().map(({ id, name, running }) => ({ id, name, running })),
    emit,
  }

  function adapterChatFor(platform: string, botId: string) {
    const config = getConfig().adapterChat
    if (!config || !platform || !botId) return
    const id = core.adapters?.instanceOf?.(platform, botId)
    return id ? config[id] : undefined
  }
  function resolvePolicy(key: string, input: any) {
    selectPolicy ??= indexChatPolicies(groups, isAdapter, live)
    const patch = adapterChatFor(input?.bot?.platform, input?.bot?.id)
    const roomModels = patch?.model ? new Set<string>() : undefined
    const policy = selectPolicy(key, input, access, key => {
      if (!input?.target || !input.bot?.selfId) return
      const services = scopes.get(key).services
      if (services.provider('llm') !== key) return
      const provider = services.get('llm')
      const model = provider?.config?.model?.get?.(input.target, input.bot.selfId)
      if (roomModels && normalizeSelection(model, true)) roomModels.add(key)
      return model
    })
    return adapterChatPolicy(policy, patch, roomModels?.has(policy.modelInstance ?? ''))
  }
  function basicPolicy(input: any) {
    const config = getConfig()
    if (paused() || !config.enabled || frozen.has('chat') || !access.allows('chat', input) ||
        modCfg('chat').enabled || [...live.values()].some(row => row.moduleId === 'chat' && !row.stopped) ||
        [...errors.keys()].some(key => key === 'chat' || key.startsWith('chat@'))) return
    const policy = resolvePolicy('chat', input)
    const provider = policy.modelInstance && live.get(policy.modelInstance)
    return { policy, lifetime: provider ? provider.lifetime.signal : undefined }
  }
  function adapterUuid(platform: string, botId: string) {
    const id = core.adapters?.instanceOf?.(platform, botId)
    return id && groups.placement.get(id)?.uuid
  }
  return {
    adapterUuid,
    basicPolicy,
    schemaOptions: (name: string, draft: Record<string, unknown>, key = '') =>
      scopes.get(key).context.dynamicSchemas.options(name, draft),
    hasRenderer: renderers.has,
    hasListeners: events.has,
    accepts: access.allows,
    validateFilter: access.validate,
    nearestChat: (owner?: string) => {
      const key = nearestChat(groups, owner)
      if (key || groups.placement.has('chat')) return key
      const chat = live.get('chat')
      return chat?.source === 'builtin' && chat.exports && !chat.stopped ? 'chat' : undefined
    },
    usesPersona: (id: string) => [...live.values()].some(rec =>
      !rec.stopped && rec.chatDefaults?.values.personaId === id),
    configuredChats: () => ['', ...instancesOf('chat').map(row => row.id)],
    chatInstances() {
      return [...live.values()].filter(rec => rec.moduleId === 'chat' && rec.exports && !rec.stopped)
        .map(rec => {
          const services = scopes.get(rec.key).services
          const uuid = groups.placement.get(rec.key)?.uuid ?? rec.key
          return {
            key: rec.key, instance: rec.instance, uuid,
            adapterUuid,
            adapterChatFor,
            policy: (input: any) => {
              const policy = resolvePolicy(rec.key, input)
              const bot = input?.bot
              policy.chatUuid = uuid
              if (bot?.selfId) policy.account = { platform: bot.platform, botId: bot.id, selfId: bot.selfId }
              if (policy.personaInstance && !policy.personaId) {
                policy.personaId = getConfig().persona?.current || 'dafeiyu'
                policy.signature = JSON.stringify([policy.signature, policy.personaId])
              }
              return policy
            },
            lifetime: rec.lifetime.signal,
            run: <T>(fn: () => T) => runPlugin(rec, fn),
            service: (name: string) => name === 'chat-typing' ? rec.exports?.typing : services.get(name),
            settings: () => instanceSettings(getConfig().ext?.chat, rec.def.settings ?? [], rec.instance),
          }
        })
    },
    canSend(input) {
      return access.allows(executingPlugin()?.key, input)
    },
    isReusable,
    addGroupInstance,
    isBuiltinAdapter: (id: string) => builtinDefs.get(id)?.kind === 'adapter',
    failedAdapters: () =>
      [...errors]
        .filter(([key, error]) => error.adapter && isEnabled(key.split('@')[0]))
        .map(([instance, error]) => ({ instance, reason: error.message })),
    isCoreModule: (id: string) => coreModules.has(id),
    disposeBotScopes,
    missingRequired(id: string, input?: RawConfig, instance?: string) {
      const def = definitions.get(id) ?? installedDefinition(id, installed.get(id))
      if (!def) return []
      return missingRequiredFields(def, isObj(input) ? input : {}, instance)
    },
    normalizeSettings(
      previous: Record<string, RawConfig>,
      next: Record<string, RawConfig>,
      patch: unknown,
    ) {
      if (isObj(patch)) {
        for (const id of Object.keys(patch)) {
          const def = definitions.get(id) ?? installedDefinition(id, installed.get(id))
          if (def && isObj(next[id]))
            next[id] = normalizePluginEdit(def, previous[id] ?? {}, next[id])
        }
      }
    },
    switchDatabase,
    toolCatalog: () => toolCatalog(core.bots?.list() || []),
    chatTools,
    toolCounts,
    toolOwner,
    registeredNames,
    builtinInventory,
    setBuiltinInstalled,
    testService: probes.test,
    adapterCatalog,
    fields,
    boot,
    sync,
    reload,
    dispose,
    shutdown,
    status,
    tasks: scheduler.list,
    rescheduleCron: scheduler.rescheduleCron,
    create: createPlugin,
    remove: removeModule,
    promptFor,
    panelSource,
    reloadOnConfigChange,
    refreshGroups,
    changeGroup,
    reloadBranch,
    cloneGroup,
    syncSelected: (ids: string[]) => scheduleSync(new Set(ids)),
    reloadDiagnostics: () => ({
      degraded: watching?.degraded ?? false,
      pending: pendingIds?.size ?? 'all',
      cleaning: [...draining.keys()],
      recent: recentUpdates.slice(),
    }),

    stopDisabled,
    stop: (id, options) => stopModule(id, options),
    use: exportsOf,
    has: hasModule,
    running: (id) => live.get(id)?.source || null,
    runAs<T>(key: string, invoke: () => T) {
      const caller = executingPlugin()
      const owner = live.get(key)
      if (!owner) throw Error('插件没有运行：' + key)
      if (caller?.key === key && caller !== owner) throw Error('插件已经重新加载：' + key)
      return runPlugin(owner, invoke)
    },
    generation: () => generation,
    services: {
      setOverride: (name: string, service: object | null) => services.setOverride(name, service),
      get: (name: string) => services.get(name),
      has: (name: string) => services.has(name),
      require: (name: string) => services.require(name),
      provide: (name: string, service: unknown) => services.provide(name, service, '@core'),
      names: () => services.names(),
    },
    pages: () =>
      [...pages.values()].sort((a, b) => a.order - b.order || a.path.localeCompare(b.path)),

    instances: (id) =>
      [...live.values()]
        .filter((rec) => rec.moduleId === id && rec.key !== id)
        .map((rec) => rec.instance),
    capabilitiesOf,

    healthUpdates,
    disableFailedStarts(attempts: { id: string; instance?: string }[]) {
      let changed = false
      for (const { id, instance } of attempts) {
        const key = instance ? instanceKey(id, instance) : id
        const error = errors.get(key)
        if (!error?.startupFailed || error.disabledAfterFailure || error.conflictWith ||
            live.has(key) || moving.has(key) || replacing.has(id) || frozen.has(key)) continue
        disableAfterFailure(key, id, instance)
        changed = true
      }
      return changed
    },
    testEnabledServices,
    summarizeModules,
    navigationRevision: () => navigationRevisionCounter,
    emit,
    emitAsync,
    claim,
    filter,
    filterSync,
    buildTools,
    bail: (event: string, ...args: unknown[]) => events.dispatch('bail', undefined, event, args),

    listen: (event, fn) => events.subscribe('@core', event, fn),
    promptBlocks,
    contextFor,
    clearTurnReminders,
    takeTurnReminders,
    rules,
    commands,
    dshTools,
    builtinOff,
    handle: (path, req, res) => routes.handle(path, req, res),
    hasRoute: (path) => routes.has(path),
    routeAccess: (path, method?: string) => routes.access(path, method),
    dir: userDir,
  }
}
