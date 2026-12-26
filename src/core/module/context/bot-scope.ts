import { currentBotRef, withBotRef } from '../../bot/target-scope.ts'
import { mkdirSync } from 'node:fs'
import { botKey } from '../../bot/instance/registry.ts'
import { resolveBotRef, type BotRef } from '../../bot/ref.ts'

export { currentBotRef }

export function withActiveBot<T>(bot: BotRef | undefined, fn: () => T): T {
  const ref = resolveBotRef(bot)
  if (!ref) return fn()
  return withBotRef(ref, fn)
}

export interface BotScope {
  readonly platform: string
  readonly botId: string
  readonly key: string
  readonly adapterInstance?: string
  readonly signal: AbortSignal
  enqueue<T>(
    task: (scope: BotScope) => T | PromiseLike<T>,
    options?: { queue?: string },
  ): Promise<T>
  state<T>(name: string, init: (scope: BotScope) => T, dispose?: (value: T) => unknown): T
  dataDir(...parts: string[]): string
  tempDir(...parts: string[]): string
  onDispose(fn: () => unknown): () => void
  dispose(): void
}

export interface BotScopeMatcher {
  adapterInstance?: string
  matchesScope?: (scope: { platform: string; botId?: string }) => boolean
}

interface InternalBotScope {
  readonly publicScope: BotScope
  readonly platform: string
  readonly botId: string
  readonly key: string
  adapterInstance?: string
  dispose(): void
}

function safeSegment(value: string): string {
  const cleaned = String(value || '_default').trim()
  if (!cleaned) return '_default'
  return cleaned.replace(
    /[^a-zA-Z0-9._-]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
}

export function botDataSegments(platform: string, botId: string) {
  return ['bots', safeSegment(platform), safeSegment(botId)]
}

const accounts = new WeakMap<object, ReturnType<typeof createBotScopeManager>>()

export function accountState(ctx: object) {
  return accounts.get(ctx)
}

export function installAccountState(ctx: object, options: Parameters<typeof createBotScopeManager>[0]) {
  accounts.set(ctx, createBotScopeManager(options))
}

function createBotScopeManager(options: {
  adapterInstanceOf?: (platform: string, botId: string) => string | undefined
  dataDir: (...parts: string[]) => string
  tempDir: (...parts: string[]) => string
  onPluginDispose: (fn: () => unknown) => () => void
  registerScopeDisposer?: (fn: (matcher?: BotScopeMatcher) => void) => () => void
}) {
  const scopes = new Map<string, InternalBotScope>()
  let pluginDisposed = false

  function resolveTarget(bot?: BotRef) {
    const ref = resolveBotRef(bot ?? currentBotRef())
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

  function getScope(bot?: BotRef): BotScope {
    if (pluginDisposed) throw Error("插件已停用")
    const target = resolveTarget(bot)
    const existing = scopes.get(target.key)
    if (existing) {
      if (target.adapterInstance && !existing.adapterInstance)
        existing.adapterInstance = target.adapterInstance
      return existing.publicScope as BotScope
    }

    const controller = new AbortController()
    const queues = new Map<string, Promise<unknown>>()
    const states = new Map<string, { value: unknown; dispose?: (value: any) => unknown }>()
    const cleanups: Array<() => unknown> = []
    let disposed = false

    const currentRef = () => ({
      platform: target.platform,
      botId: target.botId,
      adapterInstance: internal.adapterInstance,
    })

    function scopeDataDir(...parts: string[]): string {
      const dir = options.dataDir(...botDataSegments(target.platform, target.botId), ...parts)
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
    }

    const publicScope: BotScope = {
      platform: target.platform,
      botId: target.botId,
      key: target.key,
      get adapterInstance() {
        return internal.adapterInstance
      },
      signal: controller.signal,
      enqueue<T>(
        task: (scope: BotScope) => T | PromiseLike<T>,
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
        init: (scope: BotScope) => T,
        disposeFn?: (value: T) => unknown,
      ): T {
        if (disposed || pluginDisposed) throw Error('机器人作用域已释放')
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

    const internal: InternalBotScope = {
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
    botScope: getScope,
    forBot<T>(
      bot: BotRef,
      factory: (scope: BotScope) => T,
      opts?: { key?: string; dispose?: (value: T) => unknown },
    ): T {
      return getScope(bot).state(opts?.key ?? 'default', factory, opts?.dispose)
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
