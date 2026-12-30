import { rootPolicies } from './chat-policy.ts'
import { RegistrationConflict } from '../conflict.ts'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve, isAbsolute } from 'node:path'
import { panelEntry } from '../dev-repositories.ts'
import { BUILTIN_DIR } from '../loader.ts'
import type { ModuleRecord } from '../loader.ts'
import { createScheduler } from './scheduler.ts'
import { createApi } from './api.ts'
import type { BotScopeMatcher } from '../context/bot-scope.ts'
import { createContributions } from './contributions.ts'
import { createModuleCatalog } from './catalog.ts'
import type { ModuleKernel } from './module-state.ts'

export function createModuleBindings(
  kernel: ModuleKernel,
  onConflict: (rec: ModuleRecord, error: RegistrationConflict) => void,
) {
  const {
    ctx, core, getConfig, setConfig, logger, version, personaMemoryRuntime, deliverModule, chatLog,
    log, builtinDefs, scanUser, live, errors, routes, pages, runtime, access, events, emit,
    bumpNavigation, userSeen, scopes, coreModules, paused, modCfg, isEnabled, isUserOn, installed,
    changes, installedDefinition, hasModule, routesAtRoot, healthListeners, probes, note,
  } = kernel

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
    if (after === runtime.healthRevision && !runtime.disposed && !paused() && !signal?.aborted)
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
      after === runtime.healthRevision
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
    return { revision: runtime.healthRevision, entries }
  }
  const {
    toolCatalog,
    modelToolCatalog,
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
  } = createContributions(live, getConfig, onConflict, note, access.allows,
    key => runtime.groups.placement.get(key)?.uuid)
  const { status, summarizeModules } = createModuleCatalog({
    bots: () => core.bots?.list() ?? [],
    instanceOf: (platform, id) => core.adapters?.instanceOf?.(platform, id),
    registeredToolNames,
    publishedName,
    configured: id => id !== 'chat' && !rootPolicies.has(id) && (id !== 'filter' || Boolean(getConfig().modules?.filter)),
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
    discover: () => (runtime.watching ? [...installed.values()] : scanUser()),
    panelRevision: (id) => changes.revisions.get(id),
    modCfg,
    isCoreModule: (id) => coreModules.has(id),
    isUserOn,
    routesAtRoot,
    revision: () => runtime.navigationRevisionCounter,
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
    isDisposed: () => runtime.disposed,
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

  function exportsOf(id, caller?: string) {
    const path = caller ? runtime.groups.placement.get(caller)?.ancestors ?? [] : []
    let selected: ModuleRecord | undefined
    let depth = -1
    for (const rec of live.values()) {
      if (rec.moduleId !== id && rec.key !== id) continue
      const source = runtime.groups.placement.get(rec.key)?.ancestors ?? []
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

  return {
    testedOnEnable, testEnabledServices, healthUpdates, toolCatalog, modelToolCatalog, toolOwner, registeredNames,
    validateTools, buildTools, chatTools, toolCounts, promptBlocks, contextFor, clearTurnReminders,
    takeTurnReminders, rules, dshTools, status, summarizeModules, commands, disposeBotScopes,
    scheduler, makeApi, registerPage, exportsOf, pendingCleanups, draining, drain, cleanup, inside,
    panelSource,
  }
}

export type ModuleBindings = ReturnType<typeof createModuleBindings>
