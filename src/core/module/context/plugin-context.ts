import { withRenderTarget } from './execution.ts'
import { apifoxFetch } from '../../net/apifox.ts'
import { PERSONA_MEMORY_MODULE } from '../privileged.ts'
import { hostPage } from './page.ts'
import { childLifetime, createScopedHttpClient } from './application.ts'
import { Context as RuntimeContext } from './runtime.ts'
import type { HttpMethod } from '../kernel/routes.ts'
import type { AdapterHandle, AdapterSpec } from '../../../types/adapter/adapter.ts'
import type { PluginContext, PluginContextExtras } from '../../../types/plugin/ctx.ts'
import { botCollection } from '../../bot/instance/registry.ts'
import { withActiveBot } from './bot-scope.ts'
import { resolveBotRef, type BotRef } from '../../bot/ref.ts'
import { type KernelApi, contextBindings } from './context-bindings.ts'
import { FILTERED_SESSION_EVENTS, nativeEvent } from './context-events.ts'
import { installContextServices } from './context-services.ts'
import { installContextCommands } from './context-commands.ts'
import { installScopes } from './context-scopes.ts'

export { parseSignature, parseValues } from './context-commands.ts'

export type {
  LlmFacade,
  LlmSummaryOptions,
  LlmTextOptions,
  PipelineLike,
  PluginContext,
  PluginContextExtras,
  TtsFacade,
} from '../../../types/plugin/ctx.ts'

export async function createPluginContext(api: KernelApi, extras: PluginContextExtras = {}) {
  const bindings = contextBindings(api, extras)
  await bindings.native.fiber
  api.assertActive?.()
  return bindPluginContext(bindings)
}

function bindPluginContext(bindings: ReturnType<typeof contextBindings>): PluginContext {
  const { api, extras } = bindings
  const {
    host, native, ctx, value, getter, lifetime, scope, runHere, sessionFilter, readRoot,
  } = bindings
  value(
    'scope',
    new Proxy(native.scope, {
      get(target, key) {
        if (key === 'run') return scope.run
        if (key === 'isActive') return scope.isActive && target.isLive
        const member = Reflect.get(target, key, target)
        return typeof member === 'function' ? member.bind(target) : member
      },
    }),
  )
  value('signal', lifetime)
  value('id', api.id)
  value('instanceId', api.instanceId ?? api.id)
  value('inRootGroup', extras.inRootGroup !== false)
  value('instanceUuid', api.instanceUuid)
  value('version', api.version)
  value('apiVersion', api.apiVersion)
  getter('baseDir', () => api.pluginHome?.() ?? api.dir ?? '')
  value('pluginDir', api.dir || '')

  getter('config', () => api.settings())
  let publicRoot: PluginContext
  const root = new Proxy(Object.create(null), {
    get(target, key, receiver) {
      return Reflect.has(target, key)
        ? Reflect.get(target, key, receiver)
        : Reflect.get(publicRoot, key)
    },
  })
  Object.defineProperty(root, 'root', { value: root })
  Object.defineProperty(root, 'config', { enumerable: true, get: readRoot })
  value('root', root)
  value('app', root)
  getter('options', readRoot)
  Object.defineProperty(root, 'update', {
    enumerable: false,
    value: (patch: any) => api.setConfig(patch),
  })

  value('updateConfig', (patch: any, scope = 'plugin') =>
    scope === 'root'
      ? api.setConfig(patch)
      : api.saveSettings(typeof patch === 'function' ? patch(api.settings()) : patch),
  )
  const logger = Object.assign((name: string) => native.logger(name), api.log)
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    if (api.log?.[level]) logger[level] = api.log[level].bind(api.log)
  }
  value('logger', logger)
  value(
    'schema',
    host.dynamicSchemas.forPlugin(ctx, (cleanup) => api.onDispose(cleanup)),
  )
  getter('permissions', () => native.permissions)

  const renderer = extras.record && extras.renderers?.forPlugin(extras.record, sessionFilter)
  const registerComponent: PluginContext['component'] = (name, component) => {
    api.assertActive?.()
    const dispose = renderer
      ? native.collect('renderer ' + name, renderer.register(name, component))
      : native.component(name, component)
    const entries = extras.components
    if (!entries) return dispose
    const token = Symbol()
    entries.set(token, name)
    const remove = native.collect('catalog ' + name, () => entries.delete(token))
    return () => {
      dispose()
      remove()
    }
  }
  value('component', registerComponent)
  value('renderer', {
    register: registerComponent,
    has: renderer?.has ?? ((tag: string) => Boolean(native.get('component:' + tag))),
    renderOnly: renderer?.renderOnly ?? (async () => { throw Error('当前宿主不支持内容渲染') }),
  })
  for (const key of ['sleep', 'throttle'] as const) value(key, native[key].bind(native))
  value('harness', api.dsh)

  const { services, scopedModel } = installContextServices(bindings, () => publicRoot)

  value('scheduler', api.scheduler)
  value('setInterval', (fn: () => unknown, delay: number, label?: string) =>
    api.every(delay, fn, label),
  )
  value('setTimeout', (fn: () => unknown, delay: number) => api.later(delay, fn))
  value('debounce', (fn: (...args: any[]) => unknown, delay: number) => {
    api.assertActive?.()
    let cancel: (() => void) | undefined
    let disposed = false
    const dispose = api.onDispose(() => {
      disposed = true
      cancel?.()
    })
    return Object.assign(
      (...args: any[]) => {
        if (disposed || lifetime.aborted) return
        cancel?.()
        cancel = api.later(delay, () => {
          cancel = undefined
          return fn(...args)
        })
      },
      { dispose },
    )
  })
  value('effect', function (this: PluginContext, setup: Function, config?: unknown) {
    api.assertActive?.()
    const result = setup.prototype ? Reflect.construct(setup, [this, config]) : setup(this, config)
    if (typeof result === 'function') return api.onDispose(result)
    const dispose = api.onDispose(result.dispose.bind(result))
    result.dispose = dispose
    return result
  })

  value('on', (event, fn, options) =>
    event === 'dispose'
      ? api.onDispose(fn)
      : api.on(
          event,
          function (this: unknown, ...args: any[]) {
            if (
              extras.sessionFilter &&
              FILTERED_SESSION_EVENTS.has(event) &&
              args[0] &&
              !extras.sessionFilter(args[0])
            ) {
              return
            }
            const botRef =
              resolveBotRef(this as BotRef) ?? resolveBotRef(args[0]) ?? resolveBotRef(args[1])
            return withRenderTarget(args[0], () =>
            botRef ? withActiveBot(botRef, () => fn.apply(this, args)) : fn.apply(this, args),
          )
          },
          options,
        ),
  )

  value('bots', extras.bots ?? botCollection(extras.bot ? [extras.bot] : []))
  for (const mode of ['emit', 'parallel', 'serial', 'bail', 'waterfall', 'chain'] as const) {
    value(mode, (...args: any[]) => {
      api.assertActive?.()
      const caller = typeof args[0] === 'string' ? undefined : args.shift()
      const event = args.shift()
      if (nativeEvent(event)) {
        return Reflect.apply(
          native[mode],
          native,
          caller ? [caller, event, ...args] : [event, ...args],
        )
      }
      if (extras.dispatch) return extras.dispatch(mode, caller, event, args)
      if (mode === 'emit') return api.emit(event, ...args)
      return Reflect.apply(native[mode], native, [caller ?? native, event, ...args])
    })
  }
  if (extras.Schema) value('Schema', extras.Schema)
  if (extras.h) value('h', extras.h)
  if (extras.tts) value('tts', extras.tts)
  if (api.id === PERSONA_MEMORY_MODULE)
    getter('personaMemoryBridge', () => api.core.personaMemoryBridge)
  if (extras.subscriptionAccess) value('subscriptionAccess', extras.subscriptionAccess)
  if (extras.nativePreview) value('nativePreview', extras.nativePreview)

  value('adapter', async (spec: AdapterSpec, config?: unknown) => {
    if (!extras.startAdapter) throw new Error('宿主没有提供适配器注册表')
    const controller = new AbortController()
    let handle: AdapterHandle | undefined
    api.onDispose(() => {
      controller.abort()
      return handle?.dispose()
    })
    controller.signal.throwIfAborted()
    handle = await extras.startAdapter(spec, config, controller.signal)
    if (controller.signal.aborted) {
      await handle.dispose()
      controller.signal.throwIfAborted()
    }
    return handle
  })

  installContextCommands(bindings)

  getter('tools', () =>
    services?.get<typeof import('../tool-definition.ts').toolService>('tools')?.forPlugin(api.tool),
  )
  value('tool', (builder: unknown, names?: readonly string[]) => api.tool(builder, names))
  value('toolSummary', (entry) => api.toolSummary(entry))

  const registerRoute = (
    method: HttpMethod,
    path: string,
    handler: (req: any, res: any) => unknown,
    options: { access?: 'panel' | null } = {},
  ) => {
    const access = options.access === undefined ? 'panel' : options.access
    return api.route(path, handler, { method, access })
  }
  value('server', {
    ...api.http,
    get: (path: string, handler: any, options?: any) =>
      registerRoute('GET', path, handler, options),
    post: (path: string, handler: any, options?: any) =>
      registerRoute('POST', path, handler, options),
    put: (path: string, handler: any, options?: any) =>
      registerRoute('PUT', path, handler, options),
    patch: (path: string, handler: any, options?: any) =>
      registerRoute('PATCH', path, handler, options),
    delete: (path: string, handler: any, options?: any) =>
      registerRoute('DELETE', path, handler, options),
  })

  value('page', (page: any) => {
    api.assertActive?.()
    if (page.createServer) {
      if (!extras.registerPage) throw Error('当前宿主不支持注册页面')
      return hostPage(page, lifetime, extras.registerPage)
    }
    if (!extras.registerPage) return () => {}
    return extras.registerPage(page)
  })

  const childContext = (child: RuntimeContext, config?: Record<string, any>) => {
    const { signal, track } = childLifetime(lifetime, child)
    const childApi: KernelApi = {
      ...api,
      signal,
      onDispose: track,
      assertActive() {
        signal.throwIfAborted()
        api.assertActive?.()
      },
      settings: config ? () => config : api.settings,
      scheduler: api.scheduler && {
        every: (...args) => track(api.scheduler.every(...args)),
        cron: (...args) => track(api.scheduler.cron(...args)),
        at: (...args) => track(api.scheduler.at(...args)),
      },
      every: (...args) => track(api.every(...args)),
      later: (...args) => track(api.later(...args)),
      on: (...args) => track(api.on(...args)),
      route: (...args) => track(api.route(...args)),
      tool: (...args) => track(api.tool(...args)),
      toolSummary: (entry) => track(api.toolSummary(entry)),
      context: (...args) => track(api.context(...args)),
      turnReminder: (...args) => track(api.turnReminder(...args)),
      rule: (fn) => track(api.rule(fn)),
    }
    const childExtras = {
      ...extras,
      hostContext: host,
      registerPage:
        extras.registerPage && ((page, onRemove) => track(extras.registerPage(page, onRemove))),
    }
    return bindPluginContext(contextBindings(childApi, childExtras, child))
  }
  const httpFor = (selection: RuntimeContext, service: any) => {
    if (typeof service?.client !== 'function') {
      if (!service?.fetch || service.apifox) return service
      return new Proxy(service, {
        get(target, key) {
          if (key !== 'apifox') return Reflect.get(target, key)
          return (input, init) => apifoxFetch((url, options) => {
            api.assertActive?.()
            const signal = options.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime
            return target.fetch(url, { ...options, signal })
          }, input, init)
        },
      })
    }
    const raw = service.client(
      api.id,
      api.instanceId ?? api.id,
      api.assertActive,
      api.http,
      api.displayName,
      lifetime,
    )
    return createScopedHttpClient(raw, selection)
  }
  const view = installScopes(ctx, api, native, childContext, httpFor, scopedModel, runHere, extras.groupFilter)
  publicRoot = view.any()
  return view
}
