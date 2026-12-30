import { indexChatPolicies } from './chat-policy.ts'
import { adapterChatPolicy } from '../../config/adapter-chat.ts'
import { normalizeSelection } from '../../config/chat-model.ts'
import { executingPlugin, runPlugin } from '../context/execution.ts'
import { nearestChat } from './groups.ts'
import { instanceSettings } from '../../config/plugin-settings.ts'
import { Schema } from '../../config/shape/schema.ts'
import { h } from '../../message/element/element.ts'
import { createPlugin } from '../scaffold.ts'
import { instanceKey, userDir } from '../loader.ts'
import { missingRequiredFields, normalizePluginEdit } from './settings.ts'
import { isObj, type RawConfig } from '../../config/state/shared.ts'
import { createModuleState } from './module-state.ts'
import { createModuleBindings } from './module-bindings.ts'
import { createModuleLifecycle } from './module-lifecycle.ts'
import { createModuleReconciler } from './reconcile.ts'
import { createModuleQueue } from './module-queue.ts'
import { createModuleOperations } from './module-operations.ts'
import { createModuleEdits } from './group-edits.ts'

;(globalThis as { h?: typeof h }).h ??= h

;(globalThis as { Schema?: typeof Schema }).Schema ??= Schema

export * from '../loader.ts'

export * from '../governance.ts'

export * from './util.ts'

export function createModules(options: Parameters<typeof createModuleState>[0]) {
  const kernel = createModuleState(options, {
    stop: (key, options) => lifecycle.stop(key, options),
    requestSync: ids => queue.scheduleSync(ids),
  })
  const bindings = createModuleBindings(kernel, (rec, error) => lifecycle.rejectConflict(rec, error))
  const lifecycle = createModuleLifecycle(kernel, bindings)
  const reconciler = createModuleReconciler(kernel, bindings, lifecycle)
  const queue = createModuleQueue(kernel, bindings, lifecycle, reconciler)
  const operations = createModuleOperations(kernel, bindings, lifecycle, queue)
  const edits = createModuleEdits(kernel, bindings, lifecycle, queue)
  const {
    core, getConfig, builtinDefs, fields, definitions, live, errors, routes, pages, services, runtime,
    isAdapter, access, renderers, events, emit, emitAsync, claim, filter, filterSync, replacing,
    recentUpdates, scopes, coreModules, moving, paused, modCfg, isEnabled, installed,
    installedDefinition, adapterCatalog, instancesOf, hasModule, probes,
  } = kernel
  const {
    testEnabledServices, healthUpdates, toolCatalog, modelToolCatalog, toolOwner, registeredNames, buildTools, chatTools,
    toolCounts, promptBlocks, contextFor, clearTurnReminders, takeTurnReminders, rules, dshTools,
    status, summarizeModules, commands, disposeBotScopes, scheduler, exportsOf, draining, panelSource,
  } = bindings
  const { disableAfterFailure, stopModule } = lifecycle
  const { promptFor, boot, stopDisabled, scheduleSync, sync, dispose, shutdown } = queue
  const {
    builtinOff, capabilitiesOf, removeModule, switchDatabase, builtinInventory, setBuiltinInstalled,
  } = operations
  const {
    refreshGroups, changeGroup, reloadBranch, isReusable, addGroupInstance, cloneGroup, reload,
    reloadOnConfigChange,
  } = edits

  function adapterChatFor(platform: string, botId: string) {
    const config = getConfig().adapterChat
    if (!config || !platform || !botId) return
    const id = core.adapters?.instanceOf?.(platform, botId)
    return id ? config[id] : undefined
  }
  function resolvePolicy(key: string, input: any) {
    runtime.selectPolicy ??= indexChatPolicies(runtime.groups, isAdapter, live)
    const patch = adapterChatFor(input?.bot?.platform, input?.bot?.id)
    const roomModels = patch?.model ? new Set<string>() : undefined
    const policy = runtime.selectPolicy(key, input, access, key => {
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
    if (paused() || !config.enabled || runtime.groups.blocked.has('chat') || !access.allows('chat', input) ||
        modCfg('chat').enabled || [...live.values()].some(row => row.moduleId === 'chat' && !row.stopped) ||
        [...errors.keys()].some(key => key === 'chat' || key.startsWith('chat@'))) return
    const policy = resolvePolicy('chat', input)
    const provider = policy.modelInstance && live.get(policy.modelInstance)
    return { policy, lifetime: provider ? provider.lifetime.signal : undefined }
  }
  function adapterUuid(platform: string, botId: string) {
    const id = core.adapters?.instanceOf?.(platform, botId)
    return id && runtime.groups.placement.get(id)?.uuid
  }
  return {
    adapterUuid,
    basicPolicy,
    schemaOptions: (name: string, draft: Record<string, unknown>, key = '') =>
      scopes.get(key).context.dynamicSchemas.options(name, draft),
    hasRenderer: renderers.has,
    hasListeners: events.has,
    accepts: access.allows,
    commandFolders: (key: string) => runtime.groups.placement.get(key)?.folders ?? [],
    validateFilter: access.validate,
    nearestChat: (owner?: string) => {
      const key = nearestChat(runtime.groups, owner)
      if (key || runtime.groups.placement.has('chat')) return key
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
          const uuid = runtime.groups.placement.get(rec.key)?.uuid ?? rec.key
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
    toolCatalog: (preview?: Parameters<typeof toolCatalog>[1]) =>
      toolCatalog(core.bots?.list() || [], preview),
    modelToolCatalog: (preview?: Parameters<typeof modelToolCatalog>[1]) =>
      modelToolCatalog(core.bots?.list() || [], preview),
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
      degraded: runtime.watching?.degraded ?? false,
      pending: queue.pending(),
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
    generation: () => runtime.generation,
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
            live.has(key) || moving.has(key) || replacing.has(id) || runtime.groups.blocked.has(key)) continue
        disableAfterFailure(key, id, instance)
        changed = true
      }
      return changed
    },
    testEnabledServices,
    summarizeModules,
    navigationRevision: () => runtime.navigationRevisionCounter,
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
    moduleDirectory(id: string) {
      const builtin = builtinDefs.get(id)
      if (builtin && modCfg(id).useBuiltin) return builtin.packageDir
      return installed.get(id)?.dir || builtin?.packageDir
    },
  }

}
