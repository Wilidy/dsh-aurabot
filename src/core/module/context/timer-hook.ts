import { AsyncLocalStorage } from 'node:async_hooks'
import { addAbortListener } from 'node:events'
import { pluginExecution } from './execution.ts'
import type { NetworkResolver } from './network-hook.ts'

type Handle = NodeJS.Timeout
type Bucket = { timers: Set<Handle>, listener: Disposable }
type TimerScope = {
  owners: Map<AbortSignal, Bucket>
  closed: boolean
  clear: typeof clearTimeout
}
const active = new Map<NetworkResolver, TimerScope>()
let restore: (() => void) | undefined
const detach = new WeakMap<Handle, () => void>()
const ids = new Map<string, Handle>()

function release(scope: TimerScope, signal: AbortSignal) {
  const bucket = scope.owners.get(signal)
  if (!bucket) return
  for (const timer of bucket.timers) {
    detach.get(timer)?.()
    scope.clear(timer)
  }
}

function timersFor(scope: TimerScope, signal: AbortSignal) {
  let bucket = scope.owners.get(signal)
  if (!bucket) {
    const listener = addAbortListener(signal, () => release(scope, signal))
    bucket = { timers: new Set(), listener }
    scope.owners.set(signal, bucket)
  }
  return bucket.timers
}

function track(scope: TimerScope, signal: AbortSignal, timer: Handle) {
  let id: string | undefined
  const refresh = AsyncLocalStorage.bind(timer.refresh)
  const close = timer.close
  const primitive = timer[Symbol.toPrimitive]
  const dispose = timer[Symbol.dispose]
  function remove() {
    if (!detach.delete(timer)) return
    if (id !== undefined) ids.delete(id)
    const bucket = scope.owners.get(signal)
    bucket.timers.delete(timer)
    if (!bucket.timers.size) {
      scope.owners.delete(signal)
      bucket.listener[Symbol.dispose]()
    }
  }
  function attach() {
    if (scope.closed || signal.aborted) {
      close.call(timer)
      return
    }
    if (detach.has(timer)) return
    timersFor(scope, signal).add(timer)
    detach.set(timer, remove)
  }
  let cleared = false
  function cancel() {
    cleared = true
    remove()
  }
  Object.defineProperties(timer, {
    close: { configurable: true, writable: true, value() {
      cancel()
      return close.call(timer)
    } },
    [Symbol.dispose]: { configurable: true, writable: true, value() {
      cancel()
      dispose.call(timer)
    } },
    [Symbol.toPrimitive]: { configurable: true, writable: true, value() {
      const value = primitive.call(timer)
      if (detach.has(timer)) ids.set(id = String(value), timer)
      return value
    } },
    refresh: { configurable: true, writable: true, value() {
      if (scope.closed || signal.aborted || cleared) return timer
      const result = refresh.call(timer)
      if (!detach.has(timer)) {
        attach()
        if (id !== undefined) timer[Symbol.toPrimitive]()
      }
      return result
    } },
  })
  attach()
  return cancel
}

function wrapTimers() {
  let enabled = true
  const undo: Array<() => void> = []
  const cancel = new WeakMap<Handle, () => void>()
  function replace<K extends 'setTimeout' | 'setInterval' | 'clearTimeout' | 'clearInterval'>(
    key: K, original: typeof globalThis[K], hook: typeof globalThis[K],
  ) {
    globalThis[key] = hook
    undo.push(() => { if (globalThis[key] === hook) globalThis[key] = original })
  }
  for (const key of ['setTimeout', 'setInterval'] as const) {
    const original = globalThis[key]
    const hook = new Proxy(original, {
      apply(target, self, args) {
        if (!enabled) return Reflect.apply(target, self, args)
        const owner = pluginExecution()
        const scope = active.get(owner?.network)
        if (!scope || typeof args[0] !== 'function') return Reflect.apply(target, self, args)
        const signal = owner.lifetime.signal
        const callback = args[0]
        let timer: Handle
        args[0] = function (this: unknown, ...values: unknown[]) {
          if (key === 'setTimeout') detach.get(timer)?.()
          if (!signal.aborted && !scope.closed) return Reflect.apply(callback, this, values)
        }
        timer = Reflect.apply(target, self, args)
        cancel.set(timer, track(scope, signal, timer))
        return timer
      },
    })
    replace(key, original, hook)
  }
  for (const key of ['clearTimeout', 'clearInterval'] as const) {
    const original = globalThis[key]
    const hook = new Proxy(original, {
      apply(target, self, args) {
        const arg = args[0]
        const timer = typeof arg === 'number' || typeof arg === 'string' ? ids.get(String(arg)) : arg
        cancel.get(timer)?.()
        return Reflect.apply(target, self, args)
      },
    })
    replace(key, original, hook)
  }
  return () => {
    enabled = false
    for (const reset of undo) reset()
  }
}

export function installTimerHook(kernel: NetworkResolver) {
  if (active.has(kernel)) throw Error('此上下文已启用定时器 Hook')
  const scope: TimerScope = { owners: new Map(), closed: false, clear: globalThis.clearTimeout }
  restore ??= wrapTimers()
  active.set(kernel, scope)
  return () => {
    if (scope.closed) return
    scope.closed = true
    active.delete(kernel)
    for (const signal of scope.owners.keys()) release(scope, signal)
    if (!active.size) {
      restore?.()
      restore = undefined
    }
  }
}
