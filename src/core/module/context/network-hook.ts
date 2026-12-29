import { AsyncLocalStorage } from 'node:async_hooks'
import { addAbortListener } from 'node:events'
import type { Dispatcher } from 'undici'
import type { ModuleRecord } from '../loader.ts'
import { executingPlugin, runPlugin } from './execution.ts'

export interface NetworkPolicy {
  dispatcher?: Dispatcher
  signal?: AbortSignal
}
export type NetworkResolver = (plugin: ModuleRecord, inherited?: boolean) => NetworkPolicy | undefined

const active = new Map<NetworkResolver, AbortController>()
let restore: (() => void) | undefined

export function installNetworkHook(resolve: NetworkResolver) {
  if (active.has(resolve)) throw Error('此上下文已启用网络 Hook')
  const lifetime = new AbortController()
  restore ??= wrapNetwork()
  active.set(resolve, lifetime)
  return () => {
    if (active.get(resolve) !== lifetime) return
    active.delete(resolve)
    lifetime.abort()
    if (!active.size) {
      restore?.()
      restore = undefined
    }
  }
}

function currentPolicy() {
  const owner = executingPlugin()
  const resolve = owner?.network
  const hook = active.get(resolve)
  if (!hook) return
  const policy = resolve(owner)
  const signals = [owner.lifetime.signal, hook.signal]
  if (policy?.signal) signals.push(policy.signal)
  return { signals, dispatcher: policy?.dispatcher }
}

// Both native sockets and adapters that need protocol-level ping must use the
// owning plugin's dispatcher, cancellation scope and event context.
export function withSocketPolicy<T extends WebSocket>(create: (dispatcher?: Dispatcher) => T): T {
  const policy = currentPolicy()
  if (!policy) return create()
  const signal = AbortSignal.any(policy.signals)
  signal.throwIfAborted()
  const ws = runPlugin(undefined, () => create(policy.dispatcher))
  const dispatch = AsyncLocalStorage.bind(ws.dispatchEvent)
  Object.defineProperty(ws, 'dispatchEvent', { configurable: true, writable: true, value: dispatch })
  const off = addAbortListener(signal, () => ws.close())
  ws.addEventListener('close', () => off[Symbol.dispose](), { once: true })
  return ws
}

function acceptsDispatcher(Socket: typeof WebSocket) {
  const probe = new Error()
  try {
    Reflect.construct(Socket, ['invalid url', { get dispatcher() { throw probe } }])
  } catch (error) {
    return error === probe
  }
  return false
}

function wrapNetwork() {
  const original = globalThis.fetch
  const Socket = globalThis.WebSocket
  let supported: boolean | undefined
  const fetch = new Proxy(original, {
    apply(target, self, args) {
      try {
        const policy = currentPolicy()
        if (!policy) return Reflect.apply(target, self, args)
        const [input, init] = args
        const cancellation = init?.signal !== undefined ? init.signal :
          input instanceof Request ? input.signal : undefined
        if (cancellation != null) policy.signals.push(cancellation)
        const signal = AbortSignal.any(policy.signals)
        signal.throwIfAborted()
        const options = { ...init, signal }
        if (policy.dispatcher) options.dispatcher = policy.dispatcher
        return runPlugin(undefined, () => Reflect.apply(target, self, [input, options]))
      } catch (error) {
        return Promise.reject(error)
      }
    },
  })
  const socket = new Proxy(Socket, {
    construct(target, args, newTarget) {
      return withSocketPolicy(dispatcher => {
        if (!dispatcher) return Reflect.construct(target, args, newTarget)
        supported ??= acceptsDispatcher(target)
        if (!supported) throw Error('当前 Node WebSocket 不支持指定代理，已阻止直连')
        const [url, protocols] = args
        const options = protocols && typeof protocols === 'object' && !(Symbol.iterator in protocols)
          ? protocols : { protocols: protocols ?? [] }
        return Reflect.construct(target, [url, { ...options, dispatcher }], newTarget)
      })
    },
  })
  globalThis.fetch = fetch
  globalThis.WebSocket = socket
  return () => {
    if (globalThis.fetch === fetch) globalThis.fetch = original
    if (globalThis.WebSocket === socket) globalThis.WebSocket = Socket
  }
}
