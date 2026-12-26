import { rootPolicies } from './chat-policy.ts'
import { watchChanges } from '../../support/changes.ts'
import { dependencyEntries } from '../dependency-declaration.ts'
import { mkdirSync } from 'node:fs'
import { Schema } from '../../config/shape/schema.ts'
import { h } from '../../message/element/element.ts'
import { API_VERSION, userDir } from '../loader.ts'
import { createDocs } from './docs.ts'
import type { ModuleKernel } from './module-state.ts'
import type { ModuleBindings } from './module-bindings.ts'
import type { ModuleLifecycle } from './module-lifecycle.ts'
import type { ModuleReconciler } from './reconcile.ts'

export function createModuleQueue(
  kernel: ModuleKernel,
  bindings: ModuleBindings,
  lifecycle: ModuleLifecycle,
  reconciler: ModuleReconciler,
) {
  const {
    version, builtins, log, builtinDefs, roots, importer, scanUser, live, errors, routes, hostContext,
    runtime, unbind, events, emit, userSeen, instanceSeen, scopes, paused, modCfg, isEnabled, isUserOn,
    changes, hasModule, healthListeners, wanted, clearInstanceSeen,
  } = kernel
  const { status, exportsOf, pendingCleanups, draining, drain, cleanup } = bindings
  const { start, stop, stopModule } = lifecycle
  const { syncPass, syncInstances } = reconciler

  const { installDocs, promptFor } = createDocs({ userDir, version })

  const publicHandle = {
    use: exportsOf,
    has: hasModule,
    list: () => status().map(({ id, name, running }) => ({ id, name, running })),
    emit,
  }

  function boot() {
    if (runtime.disposed) return Promise.resolve()
    if (paused()) return sync()
    const users = isUserOn() ? scanUser() : []

    return (async () => {
      for (const id of ['hook', 'http']) {
        if (wanted(id, users) !== 'builtin') continue
        await start(builtinDefs.get(id), 'builtin')
        if (runtime.disposed || paused()) return
        if (id === 'http') await syncInstances(id, users)
      }
      if (runtime.disposed || paused()) return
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
      if (runtime.disposed || paused()) return
      globalThis.aurabot = {
        version,
        apiVersion: API_VERSION,
        modules: publicHandle,
        Schema,
        h,
      }
      installDocs()
      await sync()
      if (runtime.disposed || paused()) return
      startWatching()
    })().catch((error) => log.error('加载自己写的模块出错：', error.message))
  }

  function startWatching() {
    if (runtime.watching) return
    for (const dir of roots) mkdirSync(dir, { recursive: true })
    runtime.watching = watchChanges(
      roots,
      async (files) => {
        if (runtime.disposed || paused()) return
        const ids = changes.targets(files)
        if (!ids || ids.size) await scheduleSync(ids)
      },
      (message) => log.warn(message),
    )
  }

  let syncing = null
  function stopDisabled() {
    if (paused()) {
      for (const notify of healthListeners) notify()
      runtime.watching?.close()
      runtime.watching = undefined
      if (globalThis.aurabot?.modules === publicHandle) delete globalThis.aurabot

      for (const key of [...live.keys()].reverse()) stop(key, { quiet: true })
      userSeen.clear()
      instanceSeen.clear()
      errors.clear()
      return
    }
    for (const [key, rec] of live) {
      if (
        runtime.groups.blocked.has(key) ||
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
    if (runtime.disposed) return Promise.resolve()
    if (!ids) pendingIds = null
    else for (const id of ids) pendingIds?.add(id)
    for (const key of force) restart.add(key)
    if (syncing) return syncing
    syncing = Promise.resolve().then(async () => {
      try {
        while (!runtime.disposed && (!pendingIds || pendingIds.size)) {
          const batch = pendingIds
          pendingIds = new Set()
          runtime.resyncRequested = false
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
          if (runtime.resyncRequested) pendingIds = null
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

  function dispose() {
    if (runtime.disposed) return
    runtime.disposed = true
    for (const notify of healthListeners) notify()
    events.close()
    runtime.watching?.close()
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

  return {
    promptFor, boot, stopDisabled, scheduleSync, sync, dispose, shutdown,
    pending: () => pendingIds?.size ?? 'all',
  }
}

export type ModuleQueue = ReturnType<typeof createModuleQueue>
