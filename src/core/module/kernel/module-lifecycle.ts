import { rootPolicies } from './chat-policy.ts'
import { runPlugin } from '../context/execution.ts'
import { packageName } from '../../config/canvas/tree.ts'
import { dependencyEntries } from '../dependency-declaration.ts'
import { RegistrationConflict } from '../conflict.ts'
import { existsSync } from 'node:fs'
import { createPluginContext } from '../context/plugin-context.ts'
import { Schema } from '../../config/shape/schema.ts'
import { h } from '../../message/element/element.ts'
import { join } from 'node:path'
import { BUILTIN_DIR, instanceKey } from '../loader.ts'
import type { ModuleRecord } from '../loader.ts'
import { PluginConfigError } from './settings.ts'
import { runCommandTool } from './command-tool.ts'
import { loadDefinition } from './definition.ts'
import { ServiceError } from '../../service/registry.ts'
import type { ModuleKernel } from './module-state.ts'
import type { ModuleBindings } from './module-bindings.ts'

interface StartOptions {
  replaces?: any

  instance?: string
  [key: string]: any
}
export type StopOptions = { quiet?: boolean; resetSource?: boolean }

export function createModuleLifecycle(kernel: ModuleKernel, bindings: ModuleBindings) {
  const {
    core, getConfig, setConfig, version, personaMemoryRuntime, readGroups, log, builtinDefs, importer,
    fields, definitions, live, errors, routes, services, runtime, access, renderers, events, emit,
    revisions, bumpNavigation, userSeen, replacing, scopes, network, moving, modCfg, isEnabled,
    isUserOn, installed, missingService, inspected, instancesOf, probes, prepareDef, wanted,
    clearInstanceSeen,
  } = kernel
  const {
    testedOnEnable, validateTools, buildTools, clearTurnReminders, makeApi, registerPage, draining,
    drain, cleanup,
  } = bindings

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
    if (runtime.disposed || !isEnabled(def.id)) return null
    const id = def.id
    const instance = String(extra.instance || '').trim()
    if (
      !instance &&
      (modCfg(id).baseDisabled || modCfg(id).baseEnabled === false)
    )
      return null
    const key = instance ? instanceKey(id, instance) : id
    if (runtime.groups.blocked.has(key)) return null
    if (draining.has(key)) {
      const revision = revisions.get(key)
      await drain(key)
      if (runtime.disposed || runtime.groups.blocked.has(key) || !isEnabled(id) || revisions.get(key) !== revision) return null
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
    runtime.generation++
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

      const ctx = await createPluginContext(api, {
        components: rec.components,
        record: rec,
        renderers,
        hostContext: scope.context,
        inRootGroup: !runtime.groups.placement.get(key)?.ancestors.length,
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
      if (runtime.disposed || rec.stopped || live.get(key) !== rec) {
        cleanup(() => exports?.dispose?.(), key)
        return null
      }
      rec.exports = exports
      if (rec.chatDefaults) runtime.selectPolicy = undefined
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
      if (runtime.disposed || rec.stopped || live.get(key) !== rec) return null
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
    if (rec.chatDefaults) runtime.selectPolicy = undefined
    runtime.generation++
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
    if (runtime.disposed) return null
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
      if (runtime.disposed || (revisions.get(key) || 0) !== revision) return null
      if (!stillWanted()) {
        runtime.resyncRequested = true
        return null
      }
    } catch (error) {
      if (runtime.disposed || (revisions.get(key) || 0) !== revision) return null
      if (!stillWanted()) {
        runtime.resyncRequested = true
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

    if (runtime.disposed || (revisions.get(key) || 0) !== revision) return null
    if (!stillWanted()) {
      runtime.resyncRequested = true
      return null
    }
    return start(def, 'user', extra)
  }

  return { start, disableAfterFailure, stop, stopModule, startUser, rejectConflict }
}

export type ModuleLifecycle = ReturnType<typeof createModuleLifecycle>
