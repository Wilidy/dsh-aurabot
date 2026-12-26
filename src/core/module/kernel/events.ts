import { eventTarget } from './group-access.ts'
type Listener = (...args: unknown[]) => unknown
type Subscription = { owner: string; listener: Listener }
type Note = (owner: string, event: string, error: unknown) => void

export function createModuleEvents(note: Note, allows?: (owner: string, input: unknown) => boolean) {
  let closed = false
  const subscriptions = new Map<string, Subscription[]>()
  function subscribe(
    owner: string,
    event: string,
    listener: Listener,
    options?: boolean | { prepend?: boolean },
  ) {
    if (closed) return () => {}
    const subscription = { owner, listener }
    const previous = subscriptions.get(event) ?? []
    const prepend = typeof options === 'object' ? options.prepend : options
    subscriptions.set(event, prepend ? [subscription, ...previous] : [...previous, subscription])
    return () => {
      const remaining = subscriptions.get(event)?.filter((item) => item !== subscription)
      if (remaining?.length) subscriptions.set(event, remaining)
      else subscriptions.delete(event)
    }
  }
  function* listenersFor(event: string, args: unknown[], caller?: unknown, serial = false) {
    const list = subscriptions.get(event) ?? []
    if (!allows || !list.length || event === 'config' || event.startsWith('internal/')) {
      yield* list
      return
    }
    const target = eventTarget(caller, args)
    const eligible = (item: Subscription) => item.owner === '@core' || allows(item.owner, target)
    const initial = list.filter(eligible)
    if (!serial || initial.length < 2) {
      yield* initial
      return
    }
    for (const [index, item] of initial.entries()) {
      if (index && !eligible(item)) continue
      const current = subscriptions.get(event)
      if (current !== list && !current?.includes(item)) continue
      yield item
    }
  }
  async function invoke(item: Subscription, event: string, args: unknown[]) {
    try {
      return await item.listener(...args)
    } catch (error) {
      note(item.owner, event, error)
    }
  }
  function emit(event: string, ...args: unknown[]) {
    if (event === 'chat/delivery') return
    for (const item of listenersFor(event, args)) void invoke(item, event, args)
  }
  async function emitAsync(event: string, ...args: unknown[]) {
    if (event === 'chat/delivery') return
    const listeners = listenersFor(event, args, undefined, event === 'before-parse')
    if (event === 'before-parse') {
      for (const item of listeners) await invoke(item, event, args)
    } else {
      await Promise.all(Array.from(listeners, item => invoke(item, event, args)))
    }
  }
  function dispatch(
    mode: 'emit' | 'parallel' | 'serial' | 'bail' | 'waterfall' | 'chain',
    caller: unknown,
    event: string,
    args: unknown[],
  ) {
    if (event === 'chat/delivery') return
    const listeners = listenersFor(event, args, caller, mode === 'waterfall' || mode === 'serial')
    const call = (item: Subscription) => item.listener.apply(caller, args)
    const bailed = (value: unknown) => value !== false && value != null
    if (mode === 'waterfall')
      return (async () => {
        for (const item of listeners) args[0] = await call(item)
        return args[0]
      })()
    if (mode === 'chain') {
      for (const item of listeners) args[0] = call(item)
      return args[0]
    }
    if (mode === 'serial')
      return (async () => {
        for (const item of listeners) {
          const result = await call(item)
          if (bailed(result)) return result
        }
      })()
    if (mode === 'parallel') return Promise.all(Array.from(listeners, call)).then(() => {})
    for (const item of listeners) {
      const result = call(item)
      if (mode === 'bail' && bailed(result)) return result
      if (mode === 'emit')
        void Promise.resolve(result).catch((error) => note(item.owner, event, error))
    }
  }
  async function claim(event: string, ...args: unknown[]) {
    for (const item of listenersFor(event, args, undefined, true)) {
      const result = await invoke(item, event, args)
      if (event === 'before-send' ? result === false : Boolean(result)) return true
    }
    return false
  }
  async function filter<T>(event: string, value: T, ...args: unknown[]) {
    for (const item of listenersFor(event, [value, ...args], undefined, true)) {
      const result = await invoke(item, event, [value, ...args])
      if (result === null) return null
      if (result !== undefined) value = result as T
    }
    return value
  }
  function filterSync<T>(event: string, value: T, ...args: unknown[]) {
    for (const { owner, listener } of listenersFor(event, [value, ...args])) {
      try {
        const result = listener(value, ...args)
        if (result === null) return null
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(result).catch((error) => note(owner, event, error))
        } else if (result !== undefined) value = result as T
      } catch (error) {
        note(owner, event, error)
      }
    }
    return value
  }
  return {
    subscribe,
    dispatch,
    has: (event: string) => Boolean(subscriptions.get(event)?.length),
    emit,
    emitAsync,
    claim,
    filter,
    filterSync,
    close: () => {
      closed = true
      subscriptions.clear()
    },
  }
}
