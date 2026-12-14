import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
import { botKey } from '../../bot/instance/registry.ts'
import { resolveBotRef, type BotRef } from '../../config/bot-overrides.ts'
import type { RawConfig } from '../../config/state/shared.ts'
import type { PluginContext } from '../../../types/plugin/ctx.ts'
import type { Context as RuntimeContext } from './runtime.ts'

const activeBotStorage = new AsyncLocalStorage<BotRef | undefined>()

export function currentBotRef(): BotRef | undefined {
  return activeBotStorage.getStore()
}

export function withActiveBot<T>(bot: BotRef | undefined, fn: () => T): T {
  const ref = resolveBotRef(bot)
  if (!ref) return fn()
  return activeBotStorage.run(ref, fn)
}

export interface BotScope<C extends RawConfig = RawConfig> {
  readonly platform: string
  readonly botId: string
  readonly key: string
  readonly adapterInstance?: string
  readonly signal: AbortSignal
  readonly config: C
  readonly ctx: PluginContext
  enqueue<T>(
    task: (scope: BotScope<C>) => T | PromiseLike<T>,
    options?: { queue?: string },
  ): Promise<T>
  state<T>(name: string, init: (scope: BotScope<C>) => T, dispose?: (value: T) => unknown): T
  dataDir(...parts: string[]): string
  tempDir(...parts: string[]): string
  onDispose(fn: () => unknown): () => void
  dispose(): void
}

export interface BotScopeMatcher {
  adapterInstance?: string
  matchesScope?: (scope: { platform: string; botId?: string }) => boolean
}

interface InternalBotScope<C extends RawConfig = RawConfig> {
  readonly publicScope: BotScope<C>
  readonly platform: string
  readonly botId: string
  readonly key: string
  adapterInstance?: string
  dispose(): void
}

export function safeSegment(value: string): string {
  const cleaned = String(value || '_default').trim()
  if (!cleaned) return '_default'
  return cleaned.replace(
    /[^a-zA-Z0-9._-]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
}

export function createBotScopeManager(options: {
  pluginId: string
  native: RuntimeContext
  scopedView: (selection: RuntimeContext) => PluginContext
  readConfigForBot: (bot?: BotRef) => RawConfig
  adapterInstanceOf?: (platform: string, botId: string) => string | undefined
  dataDir: (...parts: string[]) => string
  tempDir: (...parts: string[]) => string
  onPluginDispose: (fn: () => unknown) => () => void
  registerScopeDisposer?: (fn: (matcher?: BotScopeMatcher) => void) => () => void
}) {
  const scopes = new Map<string, InternalBotScope>()
  let pluginDisposed = false

  function resolveTarget(bot?: BotRef) {
    const ref = resolveBotRef(bot)
    if (ref) {
      const adapterInstance =
        ref.adapterInstance ?? options.adapterInstanceOf?.(ref.platform, ref.botId)
      return { ...ref, ...(adapterInstance ? { adapterInstance } : {}) }
    }
    return {
      platform: '_default',
      botId: '_default',
      key: botKey('_default', '_default'),
    }
  }

  function getScope<C extends RawConfig = RawConfig>(bot?: BotRef): BotScope<C> {
    const target = resolveTarget(bot)
    const existing = scopes.get(target.key)
    if (existing) {
      if (target.adapterInstance && !existing.adapterInstance)
        existing.adapterInstance = target.adapterInstance
      return existing.publicScope as BotScope<C>
    }

    const controller = new AbortController()
    const queues = new Map<string, Promise<unknown>>()
    const states = new Map<string, { value: unknown; dispose?: (value: any) => unknown }>()
    const cleanups: Array<() => unknown> = []
    let disposed = false

    const scopeTag = `bot-scope:${options.pluginId}:${target.key}`
    const isolated = options.native
      .isolate(scopeTag, Symbol(scopeTag))
      .platform(target.platform)
      .intersect(
        (session: any) =>
          !session?.bot || session.bot.id === target.botId || session.selfId === target.botId,
      )
    const fork = isolated.plugin(() => {})
    const baseChildCtx = options.scopedView(fork.ctx)

    const currentRef = () => ({
      platform: target.platform,
      botId: target.botId,
      adapterInstance: internal.adapterInstance,
    })

    const childCtx = new Proxy(baseChildCtx, {
      get(obj, prop, receiver) {
        if (prop === 'config') return options.readConfigForBot(currentRef())
        if (prop === 'signal') return controller.signal
        if (prop === 'dataDir') return (...parts: string[]) => scopeDataDir(...parts)
        if (prop === 'tempDir') return (...parts: string[]) => scopeTempDir(...parts)
        return Reflect.get(obj, prop, receiver)
      },
    })

    function scopeDataDir(...parts: string[]): string {
      const dir = options.dataDir(
        'bots',
        safeSegment(target.platform),
        safeSegment(target.botId),
        ...parts,
      )
      mkdirSync(dir, { recursive: true })
      return dir
    }

    function scopeTempDir(...parts: string[]): string {
      const dir = options.tempDir(
        'bots',
        safeSegment(target.platform),
        safeSegment(target.botId),
        ...parts,
      )
      mkdirSync(dir, { recursive: true })
      return dir
    }

    function dispose() {
      if (disposed) return
      disposed = true
      scopes.delete(target.key)
      controller.abort()
      for (const fn of cleanups.splice(0).reverse()) {
        try {
          fn()
        } catch {}
      }
      for (const entry of [...states.values()].reverse()) {
        try {
          entry.dispose?.(entry.value)
        } catch {}
      }
      states.clear()
      queues.clear()
      try {
        fork.dispose()
      } catch {}
    }

    const publicScope: BotScope<C> = {
      platform: target.platform,
      botId: target.botId,
      key: target.key,
      get adapterInstance() {
        return internal.adapterInstance
      },
      signal: controller.signal,
      get config(): C {
        return options.readConfigForBot(currentRef()) as C
      },
      ctx: childCtx,
      enqueue<T>(
        task: (scope: BotScope<C>) => T | PromiseLike<T>,
        queueOpts?: { queue?: string },
      ): Promise<T> {
        const queueName = queueOpts?.queue || 'default'
        const prev = queues.get(queueName) ?? Promise.resolve()
        const run = prev.then(() => {
          if (disposed || pluginDisposed || controller.signal.aborted) {
            throw new Error(`机器人作用域已释放：${target.platform}/${target.botId}`)
          }
          return withActiveBot(currentRef(), () => task(publicScope))
        })

        const clear = () => {
          if (queues.get(queueName) === settled) queues.delete(queueName)
        }
        const settled = run.then(clear, clear)
        queues.set(queueName, settled)
        return run
      },
      state<T>(
        name: string,
        init: (scope: BotScope<C>) => T,
        disposeFn?: (value: T) => unknown,
      ): T {
        const slot = states.get(name)
        if (slot) return slot.value as T
        const value = init(publicScope)
        states.set(name, { value, dispose: disposeFn })
        return value
      },
      dataDir: scopeDataDir,
      tempDir: scopeTempDir,
      onDispose(fn: () => unknown) {
        if (disposed) {
          try {
            fn()
          } catch {}
          return () => {}
        }
        cleanups.push(fn)
        return () => {
          const idx = cleanups.indexOf(fn)
          if (idx >= 0) cleanups.splice(idx, 1)
        }
      },
      dispose,
    }

    const internal: InternalBotScope<C> = {
      publicScope,
      platform: target.platform,
      botId: target.botId,
      key: target.key,
      adapterInstance: target.adapterInstance,
      dispose,
    }

    scopes.set(target.key, internal as InternalBotScope)
    if (pluginDisposed) dispose()
    return publicScope
  }

  function disposeMatching(matcher?: BotScopeMatcher) {
    for (const entry of [...scopes.values()]) {
      if (!matcher) {
        entry.dispose()
        continue
      }
      const hitInstance = Boolean(
        matcher.adapterInstance && entry.adapterInstance === matcher.adapterInstance,
      )
      const hitScope = Boolean(
        matcher.matchesScope &&
          matcher.matchesScope({ platform: entry.platform, botId: entry.botId }),
      )
      if (hitInstance || hitScope) entry.dispose()
    }
  }

  const unregister = options.registerScopeDisposer?.(disposeMatching)
  options.onPluginDispose(() => {
    pluginDisposed = true
    unregister?.()
    disposeMatching()
  })

  return {
    configForBot<C extends RawConfig = RawConfig>(bot?: BotRef): C {
      const ref = resolveBotRef(bot)
      if (!ref) return options.readConfigForBot(undefined) as C
      const adapterInstance =
        ref.adapterInstance ?? options.adapterInstanceOf?.(ref.platform, ref.botId)
      return options.readConfigForBot(adapterInstance ? { ...ref, adapterInstance } : ref) as C
    },
    botScope: getScope,
    forBot<T, C extends RawConfig = RawConfig>(
      bot: BotRef,
      factory: (scope: BotScope<C>) => T,
      opts?: { key?: string; dispose?: (value: T) => unknown },
    ): T {
      return getScope<C>(bot).state(opts?.key ?? 'default', factory, opts?.dispose)
    },
    botScopes(): BotScope[] {
      return [...scopes.values()].map((item) => item.publicScope)
    },
    disposeBotScope(bot: BotRef): boolean {
      const target = resolveTarget(bot)
      const entry = scopes.get(target.key)
      if (!entry) return false
      entry.dispose()
      return true
    },
  }
}
