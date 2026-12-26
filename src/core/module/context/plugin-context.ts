import { provideChatPolicy } from '../kernel/chat-policy.ts'
import { assertSendable, executingPlugin, runPlugin, withRenderTarget } from './execution.ts'
import { apifoxFetch } from '../../net/apifox.ts'
import { fetchImage } from '../../net/index.ts'
import { createPlatformAccountBackend } from '../../../../packages/modules/bilibili/protocol-client.ts'
import { caller } from '../../llm/caller.ts'
import { personaHeader } from '../../../persona/frontmatter.ts'
import { requestTurn } from '../../pipeline/turn-request.ts'
import { PERSONA_MEMORY_MODULE } from '../privileged.ts'
import { hostPage } from './page.ts'
import {
  availability,
  serviceKey,
  childLifetime,
  dependencyKeys,
  createScopedHttpClient,
  linkServices,
  matchResponse,
} from './application.ts'
import { Argv, Context as RuntimeContext } from './runtime.ts'
import { stringify } from '../../message/element/element.ts'
import { themeService } from '../../config/plugin-themes.ts'
import { withCommandLifetime } from '../../pipeline/prompt.ts'
import { listMembership } from '../../../chat/inbound/filter/global-access.ts'
import type { ElementSource } from '../../../types/core/element.ts'
import { acknowledged, knownChannel, withSendTarget } from '../../bot/send-events.ts'
import { broadcastMessages } from '../../bot/instance/protocol.ts'
import { assertTarget } from '../../pipeline/target.ts'
import type { HttpMethod, RouteOptions } from '../kernel/routes.ts'

import type { AdapterHandle, AdapterSpec } from '../../../types/adapter/adapter.ts'
import type { BotsAccessor, BotLike } from '../../../types/adapter/bot.ts'
import type {
  BroadcastResult,
  CommandArg,
  CommandBuilder,
  LlmFacade,
  PipelineLike,
  PluginContext,
  PluginContextExtras,
  TtsFacade,
  ThinkOptions,
  ChatLogFacade,
  ChatFacade,
  HttpHelpers,
  ModuleSendOptions,
  TextHelpers,
} from '../../../types/plugin/ctx.ts'
import type {
  CommandOptions,
  Middleware,
  MiddlewareOptions,
  SessionFilter,
} from '../../../types/plugin/pipeline.ts'
import type { Target } from '../../../types/core/target.ts'
import { botCollection } from '../../bot/instance/registry.ts'
import { createPluginScope } from './scope.ts'
import { createChatFacade } from './chat-facade.ts'
import {
  installAccountState,
  withActiveBot,
  type BotScopeMatcher,
} from './bot-scope.ts'
import {
  resolveBotRef,
  type BotRef,
} from '../../bot/ref.ts'

export type {
  LlmFacade,
  LlmSummaryOptions,
  LlmTextOptions,
  PipelineLike,
  PluginContext,
  PluginContextExtras,
  TtsFacade,
} from '../../../types/plugin/ctx.ts'

interface KernelApi {
  source?: string
  signal?: AbortSignal
  legacySend?: boolean
  assertActive?: () => void
  id: string
  instanceId?: string
  instanceUuid?: string
  displayName?: string
  version: string
  apiVersion: number
  dir?: string
  log: Pick<PluginContext['logger'], 'info' | 'warn' | 'error' | 'debug'>
  core: Record<string, any>
  dsh: Record<string, any>
  settings: () => Record<string, any>
  saveSettings: (patch: any) => Record<string, any>
  setConfig: (patch: any) => unknown
  config: () => Record<string, any>
  adapterInstanceOf?: (platform: string, botId: string) => string | undefined
  registerScopeDisposer?: (fn: (matcher?: BotScopeMatcher) => void) => () => void
  use: (id: string) => Record<string, any> | null
  lazy: (id: string) => Record<string, any>
  has: (id: string) => boolean
  defineTool: (spec: any) => any
  tool: (builder: any, names?: readonly string[]) => () => void
  toolSummary: (entry: string | ((where: any) => string)) => () => void
  on: (
    event: string,
    fn: (...args: any[]) => unknown,
    options?: boolean | { prepend?: boolean },
  ) => () => void
  emit: (event: string, ...args: any[]) => void
  scheduler?: PluginContext['scheduler']
  every: (ms: number, fn: () => unknown, label?: string) => () => void
  later: (ms: number, fn: () => unknown) => () => void
  onDispose: (fn: () => unknown) => () => void
  context: (kind: import('../../../types/plugin/ctx.ts').PromptKind, id: string, entry: import('../../../types/plugin/ctx.ts').PromptEntry) => () => void
  turnReminder: (chatId: string, text: string) => () => void
  rule: (fn: any) => () => void
  pluginHome?: () => string
  tempDir: (...parts: string[]) => string
  dataDir: (...parts: string[]) => string
  deliver?: (
    target: Target,
    content: ElementSource,
    transmit: () => Promise<unknown>,
    options?: ModuleSendOptions,
  ) => Promise<unknown>
  proactive: PluginContext['proactive']
  ask: (options: any) => Promise<any>
  scopedThink?: (target: Target, prompt: string, options?: ThinkOptions) => Promise<string>
  scopedCooldown?: (target: Target, key?: string) => { retryAt: number; message?: string } | null
  think: (prompt: string, options?: ThinkOptions) => Promise<string>
  thinkCooldown: (key?: string) => { retryAt: number; message?: string } | null
  chatLog: ChatLogFacade
  http: Pick<HttpHelpers, 'body' | 'raw' | 'query' | 'send'>
  media: PluginContext['media']
  turnFromOwner: (sessionId: string) => boolean
  text: TextHelpers
  route: (
    path: string,
    handler: (req: any, res: any) => unknown,
    options: RouteOptions,
  ) => () => void
}

const FILTERED_SESSION_EVENTS = new Set(['message', 'message-created', 'adapter/message'])

function nativeEvent(event: string) {
  return (
    event === 'ready' ||
    event === 'fork' ||
    event.startsWith('internal/') ||
    event.startsWith('command/') ||
    event.startsWith('http/') ||
    ['command-added', 'command-updated', 'command-removed', 'command-error'].includes(event)
  )
}

export function createPluginContext(
  api: KernelApi,
  extras: PluginContextExtras = {},
  existing?: RuntimeContext,
): PluginContext {
  const host = extras.hostContext ?? new RuntimeContext()
  let native = existing
  if (!native) {
    const unlink = !extras.hostContext && extras.services && linkServices(host, extras.services)
    const fork = host.plugin(() => {})
    native = fork.ctx
    api.onDispose(() => {
      fork.dispose()
      if (!extras.hostContext) {
        unlink?.()
        return host.stop()
      }
    })
  }
  const ctx = {} as PluginContext
  const value = (key: string, v: unknown) =>
    Object.defineProperty(ctx, key, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: v,
    })
  const getter = (key: string, get: () => unknown) =>
    Object.defineProperty(ctx, key, {
      enumerable: true,
      configurable: true,
      get,
    })

  const lifetime = api.signal ?? new AbortController().signal
  const scope = createPluginScope(lifetime)
  value(
    'scope',
    new Proxy(native.scope, {
      get(target, key) {
        if (key === 'run') return scope.run
        if (key === 'isActive') return scope.isActive && target.uid !== null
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

  const readRoot = () => (extras.rootConfig ? extras.rootConfig() : api.config())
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
  const runHere = <T>(fn: () => T) => extras.record ? runPlugin(extras.record, fn) : fn()
  const sessionFilter = extras.groupFilter
    ? (session: any) => extras.groupFilter(session) && (!extras.sessionFilter || extras.sessionFilter(session))
    : extras.sessionFilter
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

  const services = extras.services
  const scopedModels = new WeakMap<object, any>()
  const scopedModel = (name: string, provider: any) => {
    if (name !== 'llm' || !provider || typeof provider !== 'object') return provider
    if (!scopedModels.has(provider)) {
      scopedModels.set(
        provider,
        new Proxy(
          {},
          {
            get(_, key) {
              const method = provider[key]
              if (typeof method !== 'function') return method
              return (...args) => {
                lifetime.throwIfAborted()
                api.assertActive?.()
                return caller.run(api.instanceId ?? api.id, () => method.apply(provider, args))
              }
            },
            has: (_, key) => key in provider,
            ownKeys: () => Reflect.ownKeys(provider),
            getOwnPropertyDescriptor: (_, key) => {
              const d = Object.getOwnPropertyDescriptor(provider, key)
              return d && { ...d, configurable: true }
            },
          },
        ),
      )
    }
    return scopedModels.get(provider)
  }
  const lookup = (id: string) => scopedModel(id, services?.get(id) ?? api.use?.(id))
  value('get', lookup)
  const lazyService = (id: string) =>
    new Proxy(
      {},
      {
        get: (_t, key) => {
          const impl: any = lookup(id)
          const v = impl?.[key]
          return typeof v === 'function' ? v.bind(impl) : v
        },
        has: (_t, key) =>
          Boolean(
            ((services?.get(id) as any) ?? (api.use?.(id) as any)) &&
            key in ((services?.get(id) as any) ?? (api.use?.(id) as any)),
          ),
      },
    )
  value('provide', (name: string, impl: any) => {
    if (!services) return () => {}
    api.assertActive?.()
    const off = services.provide(name, impl, api.instanceId ?? api.id)
    api.onDispose(off)
    return off
  })
  value('theme', (id, theme) => ctx.provide(themeService(id, theme), structuredClone(theme)))
  value('require', (name: string) => {
    if (!services) throw new Error('宿主没有提供服务表')
    return scopedModel(name, services.require(name))
  })
  value('services', {
    get: (name: string) => scopedModel(name, services?.get(name) ?? null),
    has: (name: string) => Boolean(services?.has(name)),
    require: (name: string) => {
      if (!services) throw new Error('宿主没有提供服务表')
      return scopedModel(name, services.require(name))
    },
    names: () => services?.names() ?? [],
  })
  value('has', (id: string) => api.has(id))
  value('accessOf', (session: Parameters<PluginContext['accessOf']>[0]) => {
    if (session.authority === 0) return 'blacklisted'
    const membership = listMembership(readRoot().inboundAccess, session.bot, session)
    return membership === 'blacklisted' ? membership : session.authority === 5 ? 'owner' : membership
  })
  value('lazy', (id: string) => lazyService(id))
  const generation = (name: 'generateImage' | 'generateVideo') => async (prompt, options?) => {
    api.assertActive?.()
    const provider = services?.require(name)
    if (typeof provider?.generate !== 'function') throw new Error('缺少生成服务 ' + name)
    const result = await caller.run(api.instanceId ?? api.id, () => provider.generate(prompt, options))
    api.assertActive?.()
    if (services.get(name) !== provider) throw new Error('生成服务已经重新加载')
    return result
  }
  const textModel = () => {
    lifetime.throwIfAborted()
    api.assertActive?.()
    return services?.get('llm') ?? extras.llm ?? services?.require('llm')
  }
  value('llm', {
    get config() {
      return textModel().config
    },
    generate: (...args) =>
      caller.run(api.instanceId ?? api.id, () => textModel().generate(...args)),
    polish: (...args) => caller.run(api.instanceId ?? api.id, () => textModel().polish(...args)),
    rewrite: (...args) => caller.run(api.instanceId ?? api.id, () => textModel().rewrite(...args)),
    summarize: (...args) =>
      caller.run(api.instanceId ?? api.id, () => textModel().summarize(...args)),
    generateImage: generation('generateImage'),
    generateVideo: generation('generateVideo'),
  })
  getter('sing', () => services?.get('sing') ?? null)
  const model = new Proxy(native.model, {
    get(target, key) {
      if (key === 'extend')
        return (...args: unknown[]) => {
          api.assertActive?.()
          const result = Reflect.apply(target.extend, target, args)
          native.inject([availability('database')], () => {
            const database = services.require('database')
            Reflect.apply(database.extend, database, args)
          })
          return result
        }
      const database = services?.get('database') ?? target
      const value = Reflect.get(database, key, database)
      return typeof value === 'function' ? value.bind(database) : value
    },
  })
  value('model', model)
  type BrowserService = NonNullable<PluginContext['puppeteer']>
  const browserClients = new WeakMap<BrowserService, BrowserService>()
  getter('puppeteer', () => {
    const service = services?.get<BrowserService>('puppeteer')
    if (!service) return null
    let client = browserClients.get(service)
    if (!client) {
      client = {
        executablePath: () => service.executablePath(),
        touch: (page) => service.touch(page),
        launch: (options = {}) =>
          scope.run((signal) => service.launch({ ...options, signal }), options.signal),
      }
      browserClients.set(service, client)
    }
    return client
  })
  const ffmpegClients = new WeakMap<
    NonNullable<PluginContext['ffmpeg']>,
    NonNullable<PluginContext['ffmpeg']>
  >()
  getter('ffmpeg', () => {
    const service = services?.get<NonNullable<PluginContext['ffmpeg']>>('ffmpeg')
    if (!service) return null
    let client = ffmpegClients.get(service)
    if (!client) {
      client = {
        path: () => service.path(),
        run: (args, options = {}) =>
          scope.run((signal) => service.run(args, { ...options, signal }), options.signal),
      }
      ffmpegClients.set(service, client)
    }
    return client
  })
  value('defineTool', (spec: any) => api.defineTool(spec))
  let legacyIndex = 0
  const legacyContext = (entry: any) => api.context('context', 'legacy-' + ++legacyIndex, entry)
  const prompt = {
    section: (id, entry) => api.context('section', id, entry),
    context: (id, entry) => api.context('context', id, entry),
    turn: (id, entry) => api.context('turn', id, entry),
    append: (chatId, text) => api.turnReminder(chatId, text),
  } satisfies PluginContext['prompt']
  value('prompt', Object.assign(legacyContext, prompt))
  value('reminder', { add: legacyContext, push: legacyContext, turn: prompt.append })
  value('rule', (entry: any) => {
    if (typeof entry !== 'string') return api.rule(entry)
    const markdown = entry.replace(/^\uFEFF/, '')
    const header = /^---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown) ?? personaHeader(markdown)
    if (!header && /^---[ \t]*(?:\r?\n|$)/.test(markdown))
      throw new Error('系统规则 Markdown 的元信息缺少结束分隔线 ---')
    const body = markdown.slice(header?.[0].length ?? 0).trim()
    return body ? api.rule('\n' + body + '\n') : () => {}
  })

  value('proactive', api.proactive)
  value('background', { think: api.think, cooldown: api.thinkCooldown })
  value('ask', (options: any) => caller.run(api.instanceId ?? api.id, () => api.ask(options)))
  value('think', (prompt: string, options?: ThinkOptions) =>
    api.think(prompt, options).then((out: unknown) => String(out ?? '')),
  )
  value('thinkCooldown', (key?: string) => api.thinkCooldown(key))
  value('chat', createChatFacade(api.core, runHere, defaults => {
    api.assertActive?.()
    if (existing) throw Error('请使用插件启动时收到的 Context 注册聊天策略')
    provideChatPolicy(extras.record, defaults, extras.sessionFilter)
  }))
  value('tasks', {
    handoffs: (room, userId, taskId) => api.core.hub?.taskHandoffs?.(room, userId, taskId) ?? [],
  })
  value('assets', {
    list: (room, mid, uid, before, id) => api.core.hub?.listAssets?.(room, mid, uid, before, id) ?? [],
    read: async (room, id) => api.core.hub?.readAsset?.(room, id),
  })
  value('media', {
    ...api.media,
    download: (url: string, maxBytes: number) => scope.run(signal => {
      const service = services?.get('http')
      if (!service || (service.networkPolicy && !service.networkPolicy().dispatcher)) return api.media.download(url, maxBytes)
      if (!/^https?:\/\//i.test(url)) throw new Error('图片需要 HTTP 地址')
      return fetchImage(url, {
        maxBytes, signal, allowLocal: false, allowLanFile: false, cache: false,
        fetchImpl: (url, init) => publicRoot.http!.fetch(String(url), init),
      })
    }),
  })
  value('turnFromOwner', (sessionId: string) => api.turnFromOwner(sessionId))
  value('text', api.text)
  value('tempDir', (...parts: string[]) => api.tempDir(...parts))
  value('dataDir', (...parts: string[]) => api.dataDir(...parts))

  value('createPlatformAccountBackend', () => createPlatformAccountBackend(publicRoot))
  getter('platformAccounts', () => {
    const accounts = services?.get<NonNullable<PluginContext['platformAccounts']>>('platform-accounts')
    if (!accounts) return undefined
    return {
      ...accounts,
      withPage: (site, read, signal, onBlocked) =>
        accounts.withPage(site, read, signal ? AbortSignal.any([lifetime, signal]) : lifetime, onBlocked),
    }
  })
  value('imageProviders', {
    async register(provider) {
      lifetime.throwIfAborted()
      const registry =
        services?.get<import('../../service/image-providers.ts').ImageProviders>('image-providers')
      if (!registry) throw Error('生图服务注册表不可用')
      const dispose = await registry.register(api.instanceId || api.id, provider, lifetime)
      api.onDispose(dispose)
      return dispose
    },
  })
  getter('subscriptions', () => {
    const dispatcher = services?.get('subscriptions') as
      import('../../../../packages/sdk/types/context.js').SubscriptionDispatcher | undefined
    if (!dispatcher) return undefined
    return {
      register: (source) => {
        lifetime.throwIfAborted()
        api.assertActive?.()
        api.onDispose(dispatcher.register(api.instanceId ?? api.id, source))
      },
      configured: (feature) => dispatcher.configured(api.instanceId ?? api.id, feature),
      publish: (notice) => {
        lifetime.throwIfAborted()
        api.assertActive?.()
        return dispatcher.publish(api.instanceId ?? api.id, notice, lifetime)
      },
    }
  })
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

  const pipeline = extras.pipeline
  value(
    'requestTurn',
    (session) =>
      !api.signal.aborted &&
      (!sessionFilter || sessionFilter(session)) &&
      requestTurn(session),
  )
  value('middleware', (fn: Middleware, options?: boolean | MiddlewareOptions) => {
    if (!pipeline) return () => {}
    const off = pipeline.use(
      (session, next) => {
        if (sessionFilter && !sessionFilter(session)) return next()
        const previous = executingPlugin()
        return runHere(() => withRenderTarget(session, () => withCommandLifetime(api.signal, () =>
          withActiveBot(session, () => fn(session, () => runPlugin(previous, () => withCommandLifetime(undefined, next)))),
        )))
      },
      typeof options === 'boolean' ? { prepend: options } : options,
    )
    api.onDispose(off)
    return off
  })
  const composeSessionFilter = (filter?: SessionFilter): SessionFilter | undefined => {
    if (!sessionFilter) return filter
    if (!filter) return sessionFilter
    return (session) => Boolean(sessionFilter!(session) && filter(session))
  }
  const registerCommand = (
    signature: string,
    handler: (...args: any[]) => unknown,
    filter?: SessionFilter,
    meta: CommandOptions = {},
  ) => {
    if (!pipeline) return () => {}
    if (api.settings().registerCommands === false) return () => {}
    const parsed = parseSignature(signature)
    if (!meta.primary && !parsed.name.startsWith('/') && parsed.name.includes('/')) {
      const short = parsed.name.slice(parsed.name.lastIndexOf('/') + 1)
      parsed.name = parsed.name.replaceAll('/', '.')
      meta = { ...meta, aliases: [short] }
    }
    const off = pipeline.command(
      parsed.name,
      (...args) =>
        withCommandLifetime(api.signal, () =>
          runHere(() => withRenderTarget(args[0], () => withActiveBot(args[0], () => handler(...args)))),
        ) as any,
      {
        authority: 1,
        ...meta,
        filter: composeSessionFilter(filter),
        module: api.id,
        instance: api.instanceId,

        builtinOwnerCommand: api.source === 'builtin' && api.id === 'owner-commands',
      },
    )
    api.onDispose(off)
    return off
  }
  const commandTool = extras.commandTool
  const commandBuilder = (
    signature: string,
    filter: SessionFilter,
    description = '',
    config: CommandOptions = {},
  ): CommandBuilder => {
    const selected = native.intersect((session) => !filter || filter(filterSession(session)))
    const previous = new Set(selected.$commander._commandList)
    const cleanSignature = normalizeCommandSignature(signature)
    const command = selected.command(cleanSignature, description, config)
    const name = command.name
    const head = parseSignature(cleanSignature).name
    if (!head.startsWith('/') && head.includes('/'))
      command.alias(head.slice(head.lastIndexOf('/') + 1))
    const meta = {
      description,
      usage: '',
      aliases: Object.keys(command._aliases).filter((alias) => alias !== name),
      authority: config.authority ?? 1,
      ...(config.silentUnpermitted ? { silentUnpermitted: true } : {}),
    }
    const registrations = new Map<string, () => void>()
    const extras: (() => void)[] = []
    const invoke = async (session, raw: string, alias: string) => {
      const defaults = command._aliases[alias]
      const parsed = command.parse({
        ...Argv.parse(raw),
        session,
        args: [...(defaults?.args ?? [])],
        options: { ...defaults?.options },
      })
      if (parsed.error) return parsed.error
      for (const key of Object.keys(parsed.options)) {
        const option = command._options[key]
        if (!option) continue
        if ((session.authority ?? 1) < (option.authority ?? 0)) return '权限不足，无法使用该选项。'
        if (
          option.permissions?.length &&
          !(await native.permissions.test(option.permissions, session))
        )
          return '权限不足，无法使用该选项。'
      }
      let live = true
      const callTool = async (key: string, args = {}) => {
        if (!live || api.signal?.aborted || !commandTool)
          return { ok: false, message: '当前指令无法调用工具' }
        return commandTool(session, key, args)
      }
      try {
        return await command.execute({ ...parsed, command, rawArgs: raw, callTool } as any)
      } finally {
        live = false
      }
    }
    let active = false
    const register = () => {
      if (!active) return
      for (const key of [name, ...meta.aliases]) {
        if (!registrations.has(key))
          registrations.set(
            key,
            registerCommand(key, invoke, filter, {
              ...meta,
              examples: command._examples,
              primary: name,
            }),
          )
      }
    }
    const unregister = () => {
      for (const off of registrations.values()) off()
      registrations.clear()
    }
    const override = {
      authority(level: number) {
        if (!Number.isInteger(level) || level < 0 || level > 5)
          throw new Error('指令权限等级范围是 0 至 5')
        command.config.authority = meta.authority = level
        unregister()
        register()
        return builder
      },
      description(text: string) {
        meta.description = String(text || '')
        unregister()
        register()
        return builder
      },
      usage(text) {
        command.usage(text)
        meta.usage = typeof text === 'string' ? text : ''
        unregister()
        register()
        return builder
      },
      alias(...names) {
        const cleaned = names.map((item) =>
          typeof item === 'string' ? normalizeAliasName(item) : item,
        )
        Reflect.apply(command.alias, command, cleaned)
        meta.aliases = Object.keys(command._aliases).filter((alias) => alias !== name)
        unregister()
        register()
        return builder
      },
      subcommand(
        def: string,
        descriptionOrConfig?: string | CommandOptions,
        options?: CommandOptions,
      ) {
        const desc = typeof descriptionOrConfig === 'string' ? descriptionOrConfig : ''
        const child = commandBuilder(
          name + (/^[./]/.test(def) ? '' : '/') + def,
          filter,
          desc,
          typeof descriptionOrConfig === 'object' ? descriptionOrConfig : options,
        )
        extras.push(() => child.dispose())
        return child
      },
      shortcut(pattern, options) {
        const before = new Set(selected.$processor._matchers)
        command.shortcut(pattern, options)
        const matcher = [...selected.$processor._matchers].find((item) => !before.has(item))
        if (matcher)
          extras.push(
            ctx.middleware(async (session, next) => {
              const response = matchResponse(selected, filterSession(session), matcher)
              if (!response) return next()
              const nodes = await response()
              const text = nodes[0]?.children?.map((child) => child.attrs.content).join('')
              if (!text) return next()
              const result = await pipeline?.execute?.(session, text)
              return result?.value
            }),
          )
        return builder
      },
      action(fn, prepend) {
        command.action(fn, prepend)
        active = true
        register()
        return builder
      },
      dispose() {
        active = false
        unregister()
        for (const off of extras.splice(0)) off()
        if (!previous.has(command) && selected.$commander.get(name) === command) command.dispose()
      },
    }
    const builder = new Proxy(command, {
      get(target, key) {
        if (Object.hasOwn(override, key)) return Reflect.get(override, key)
        const value = Reflect.get(target, key, target)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const result = Reflect.apply(value, target, args)
          return result === target ? builder : result
        }
      },
    }) as unknown as CommandBuilder
    api.onDispose(() => builder.dispose())
    return builder
  }
  value(
    'command',
    (
      signature: string,
      handler?: Function | string | CommandOptions,
      config?: CommandOptions,
      filter?: SessionFilter,
    ) => {
      if (typeof signature !== 'string' || !signature.trim())
        throw new TypeError('ctx.command 只接受非空字符串签名')
      return typeof handler === 'function'
        ? registerCommand(signature, handler as (...args: any[]) => unknown, filter)
        : commandBuilder(
            signature.trim(),
            filter,
            typeof handler === 'string' ? handler : '',
            typeof handler === 'object' ? handler : config,
          )
    },
  )

  value('commands', (session?: unknown) => pipeline?.list?.(session as any) ?? [])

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
    return createPluginContext(childApi, childExtras, child)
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

function filterSession(session: any) {
  if (!session || typeof session !== 'object') return session
  if (
    session.platform !== undefined &&
    session.selfId !== undefined &&
    session.isDirect !== undefined
  )
    return session
  return new Proxy(session, {
    get(target, key, receiver) {
      if (key === 'platform') return target.platform ?? target.bot?.platform
      if (key === 'selfId') return target.selfId ?? target.bot?.selfId
      if (key === 'isDirect') return target.isDirect ?? target.type === 'private'
      if (key === 'guildId')
        return target.guildId ?? (target.type === 'group' ? target.channelId : undefined)
      return Reflect.get(target, key, receiver)
    },
  })
}

function sessionOfEvent(value: any) {
  if (!value || typeof value !== 'object') return null
  const session = value.session ?? value
  return typeof session.type === 'string' || session.bot || session.platform
    ? filterSession(session)
    : null
}

async function broadcast(
  send: (target: Target, content: ElementSource, options?: ModuleSendOptions) => Promise<unknown>,
  targets: Target[],
  content: ElementSource,
  options: { timeoutMs?: number } = {},
  assertActive?: () => void,
): Promise<BroadcastResult[]> {
  const results: BroadcastResult[] = []
  for (const target of Array.isArray(targets) ? targets : []) {
    assertActive?.()
    try {
      const receipt = await send(target, content, options)
      if (!acknowledged(receipt)) throw Error('消息未投递')
      results.push({ target, ok: true })
    } catch (error) {
      results.push({ target, ok: false, error: messageOf(error) })
    }
  }
  return results
}

async function assignedBroadcast(
  bots: BotsAccessor,
  database: PluginContext['database'],
  wanted: Set<string> | undefined,
  content: ElementSource,
  forced = false,
) {
  const rows: {
    id: string
    platform: string
    kind: string
    botId: string
    assignee: string
    flag: number
  }[] = await database.get('channel', {})
  return (
    await Promise.all(
      bots.map((bot) => {
        const channels = rows.filter(
          (row) =>
            row.kind !== 'private' &&
            row.platform === bot.platform &&
            row.botId === bot.id &&
            row.assignee === bot.selfId &&
            (forced || !(row.flag & 4)) &&
            (!wanted || wanted.has(row.platform + ':' + row.id)),
        )
        return bot.broadcast([...new Set(channels.map((row) => row.id))], content)
      }),
    )
  ).flat()
}

function messageOf(error: unknown): string {
  return String((error as { message?: string })?.message ?? error).slice(0, 300)
}

function installScopes(
  ctx: PluginContext,
  api: KernelApi,
  native: RuntimeContext,
  childContext: (child: RuntimeContext, config?: Record<string, any>) => PluginContext,
  httpFor: (selection: RuntimeContext, service: any) => any,
  scopedModel: (name: string, provider: any) => any,
  runHere: <T>(fn: () => T) => T,
  groupFilter?: (session: { target: Target }) => boolean,
): PluginContext {
  let bots: BotsAccessor
  const plugins = new WeakMap<object, Parameters<RuntimeContext['plugin']>[0]>()
  const scoped = (selection: RuntimeContext): PluginContext => {
    const accepts = (session: unknown) => selection.filter(session as never)

    const view = Object.create(
      Object.getPrototypeOf(ctx),
      Object.getOwnPropertyDescriptors(ctx),
    ) as PluginContext

    view.tool = (builder, names) =>
      ctx.tool((where) => {
        const t = where.target
        if (
          !accepts({
            ...where.session,
            ...t,
            channelId: t?.id,
            bot: ctx.bots?.get(t?.botId, t?.platform),
          })
        )
          return []
        return typeof builder === 'function' ? builder(where) : builder
      }, names)
    view.middleware = (fn, options) =>
      ctx.middleware(
        (session, next) => (accepts(filterSession(session)) ? fn(session, next) : next()),
        options,
      )

    view.command = ((signature, handler, config) => {
      const base = ctx.command as Function
      return base(signature, handler, config, (session) => accepts(filterSession(session)))
    }) as PluginContext['command']

    view.on = (event, fn, options) => {
      if (event === 'dispose') return ctx.on(event, fn)
      if (nativeEvent(event)) {
        const prepend = typeof options === 'boolean' ? options : options?.prepend
        return selection.on(
          event as 'ready',
          function (this: unknown, ...args: any[]) {
            const botRef =
              resolveBotRef(this as BotRef) ?? resolveBotRef(args[0]) ?? resolveBotRef(args[1])
            return runHere(() => botRef
              ? withActiveBot(botRef, () => (fn as Function).apply(this, args))
              : (fn as Function).apply(this, args))
          } as () => void,
          prepend,
        )
      }
      return ctx.on(
        event,
        function (this: unknown, ...args: any[]) {
          const session = sessionOfEvent(this) ?? sessionOfEvent(args[0])
          if (session && !accepts(session)) return undefined
          return fn.apply(this, args)
        },
        options,
      )
    }

    view.before = (event, listener, append = false) => {
      const parts = event.split('/')
      parts[parts.length - 1] = 'before-' + parts.at(-1)
      return view.on(parts.join('/'), listener, !append)
    }
    view.once = (event, listener, options?) => {
      let fired = false
      const dispose = view.on(
        event,
        function (this: unknown, ...args: any[]) {
          if (fired) return
          fired = true
          dispose()
          return listener.apply(this, args)
        },
        options,
      )
      return dispose
    }

    const scopedBots = new WeakMap<BotLike, BotLike>()
    const scopedBot = (bot: BotLike) => {
      let wrapped = scopedBots.get(bot)
      if (wrapped) return wrapped
      wrapped = new Proxy(bot, {
        get(original, key) {
          if (key === 'sendMessage' || key === 'sendPrivateMessage') {
            return (id, content, options) => {
              const known = key === 'sendMessage' ? knownChannel(original, id) : undefined
              if (known === null) throw Error('频道 ID 有多个会话，请传入 session.target')
              return send(
                known ?? {
                  platform: original.platform,
                  botId: original.id,
                  type: key === 'sendPrivateMessage' ? 'private' : 'channel',
                  id,
                },
                content,
                options,
                original,
                true,
              )
            }
          }
          if (key === 'internal') return original.internal
          if (key === 'broadcast')
            return (channels: string[], content: unknown, interval?: number) =>
              broadcastMessages(wrapped!, channels, content, interval)
          const member = Reflect.get(original, key, original)
          return typeof member === 'function' ? member.bind(original) : member
        },
      })
      scopedBots.set(bot, wrapped)
      return wrapped
    }
    view.bots = bots ??= botCollection(ctx.bots, scopedBot)
    Object.defineProperty(view, 'satori', {
      get: () =>
        new Proxy(selection.satori, {
          get(target, key) {
            if (key === 'bots') return view.bots
            if (key === 'component') return view.component
            return Reflect.get(target, key)
          },
        }),
    })
    const checkTarget = (target: Target, global = false) => {
      api.assertActive?.()
      assertTarget(target)
      if (groupFilter && !groupFilter({ target })) throw Error('目标不在当前分组允许的范围内')
      const bot = ctx.bots.get(target.botId, target.platform)
      if (
        !global &&
        !accepts({
          platform: target.platform,
          selfId: bot?.selfId,
          type: target.type,
          isDirect: target.type === 'private',
          userId: target.type === 'private' ? target.id : undefined,
          channelId: target.id,
          guildId: target.type === 'group' ? target.id : undefined,
        })
      )
        throw Error('目标不在当前插件作用域内')
    }
    const send = async (
      destination: Target,
      content: ElementSource,
      options?: ModuleSendOptions,
      expected?: BotLike,
      global = false,
    ) => {
      checkTarget(destination, global)
      assertSendable()
      const target = { ...destination }
      const bot = ctx.bots?.get(target.botId, target.platform)
      if (expected && bot !== expected) throw Error('机器人实例已更换')
      if (bot?.status !== 'online')
        throw Error(`没有可用的「${target.platform}」机器人 ${target.botId}`)
      const sendOptions = options && {
        replyTo: options.replyTo,
        timeoutMs: options.timeoutMs,
      }
      const transmit = () => runHere(() =>
        withSendTarget(bot, target, () =>
          target.type === 'private'
            ? bot.sendPrivateMessage(target.id, content, sendOptions)
            : bot.sendMessage(target.id, content, sendOptions),
        ))
      return api.deliver ? api.deliver(target, content, transmit, options) : transmit()
    }
    const thoughtTarget = async (bot: BotLike, channel: string | Pick<Target, 'id' | 'type'>) => {
      if (
        !bot ||
        (bot !== view.bots?.get(bot.id, bot.platform) &&
          bot !== ctx.bots?.get(bot.id, bot.platform))
      )
        throw Error('请选择当前机器人实例')
      let address: Pick<Target, 'id' | 'type'>
      if (typeof channel !== 'string') address = channel
      else {
        const known = knownChannel(ctx.bots.get(bot.id, bot.platform), channel)
        if (known === null) throw Error('频道 ID 有多个会话，请传入 session.target')
        if (known) {
          checkTarget(known)
          return known
        }
        const info = await bot.getChannel(channel)
        if (info.type === 'direct') {
          const user = (info.raw as { recipient?: { id?: string } })?.recipient?.id
          if (!user) throw Error('适配器尚未提供私聊用户 ID，请传入 session.target')
          address = { type: 'private', id: user }
        } else
          address = {
            type: info.guildId === info.id ? 'group' : 'channel',
            id: channel,
          }
      }
      const target = {
        id: address.id,
        type: address.type,
        botId: bot.id,
        platform: bot.platform,
      }
      checkTarget(target)
      return target
    }
    view.think = (async (bot: BotLike | string, channel, prompt?, options?) => {
      if (typeof bot === 'string') return ctx.think(bot, channel)
      return api.scopedThink(await thoughtTarget(bot, channel), prompt, options)
    }) as PluginContext['think']
    view.thinkCooldown = ((bot, channel?, key?) =>
      typeof bot === 'object'
        ? thoughtTarget(bot, channel).then((target) => api.scopedCooldown(target, key))
        : ctx.thinkCooldown(bot)) as PluginContext['thinkCooldown']

    if (api.legacySend)
      Object.defineProperty(view, 'sendTo', {
        value: send,
        configurable: true,
      })
    const broadcastAssigned = (channelsOrMessage: any, messageOrForced?: any, force?: boolean) => {
      const list =
        Array.isArray(channelsOrMessage) &&
        channelsOrMessage.every((id) => typeof id === 'string') &&
        messageOrForced !== undefined &&
        typeof messageOrForced !== 'boolean'
      const channels = list ? new Set<string>(channelsOrMessage) : undefined
      const message = list ? messageOrForced : channelsOrMessage
      if (!message || channels?.size === 0) return Promise.resolve([])
      return assignedBroadcast(
        view.bots,
        view.database,
        channels,
        message,
        list ? force : messageOrForced,
      )
    }
    Object.defineProperty(view, 'broadcast', {
      get: () => (view.database ? broadcastAssigned : undefined),
    })
    view.broadcastTo = ((bot: any, channels: any, content: any, options?: ModuleSendOptions) => {
      if (Array.isArray(bot)) return broadcast(send, bot, channels, content, api.assertActive)
      if (
        !bot ||
        (bot !== view.bots?.get(bot.id, bot.platform) &&
          bot !== ctx.bots?.get(bot.id, bot.platform))
      )
        throw Error('请选择已连接的机器人')
      const selectedBot = ctx.bots.get(bot.id, bot.platform)
      const targets: Target[] = channels.map((id) => {
        const known = knownChannel(ctx.bots.get(bot.id, bot.platform), String(id))
        if (known === null) throw Error('频道 ID 有多个会话')
        return (
          known ?? {
            platform: bot.platform,
            botId: bot.id,
            type: 'channel',
            id: String(id),
          }
        )
      })
      return broadcast(
        (target, value, opts) => send(target, value, opts, selectedBot),
        targets,
        content,
        options,
        api.assertActive,
      )
    }) as PluginContext['broadcastTo']
    view.chatLog = {
      read(target, day) {
        checkTarget(target)
        return api.chatLog.read(target, day)
      },
      append(target, who, text, userId) {
        checkTarget(target)
        return api.chatLog.append(target, who, text, userId)
      },
    }

    view.match = (pattern, response, options = {}) =>
      view.middleware(async (session, next) => {
        const reply = matchResponse(selection, filterSession(session), {
          ...options,
          pattern,
          response,
          context: selection,
        })
        if (!reply) return next()
        const elements = await reply()
        return stringify(elements)
      })
    view.inject = (deps, apply) =>
      selection.inject(dependencyKeys(selection, deps), (child) => apply(childContext(child)))
    Object.defineProperty(view, 'using', { value: view.inject })
    view.plugin = (plugin, config = {}) => {
      let wrapper = plugins.get(plugin)
      if (!wrapper) {
        const spec = plugin as {
          name?: string
          reusable?: boolean
          reactive?: boolean
          Config?: any
          inject?: Parameters<typeof dependencyKeys>[1]
        }
        wrapper = {
          name: spec.name,
          reusable: spec.reusable,
          reactive: spec.reactive,
          Config: spec.Config,
          inject: dependencyKeys(selection, spec.inject ?? []),
          apply(child, settings) {
            const context = childContext(child, settings)
            if (typeof plugin !== 'function')
              return plugin.apply(context, settings as Parameters<typeof plugin.apply>[1]) as any
            if (plugin.prototype && typeof plugin.prototype === 'object') {
              const instance = Reflect.construct(plugin, [context, settings])
              if (instance[RuntimeContext.expose])
                context.set(instance[RuntimeContext.expose], instance)
              if (typeof instance.fork === 'function')
                child.on('fork', instance.fork.bind(instance))
              return typeof instance.dispose === 'function' ? () => instance.dispose() : undefined
            }
            return Reflect.apply(plugin, undefined, [context, settings])
          },
        }
        plugins.set(plugin, wrapper)
      }
      return selection.plugin(wrapper, config)
    }
    view.filter = (session) => {
      const inbound = ctx.services.get('filter')
      return (typeof inbound !== 'function' || inbound(session)) && accepts(filterSession(session))
    }
    for (const key of ['self', 'user', 'platform', 'guild', 'channel', 'private'] as const) {
      view[key] = (...values: string[]) => scoped(selection[key](...values))
    }
    view.any = () => scoped(selection.any())
    view.never = () => scoped(selection.never())
    for (const key of ['intersect', 'union', 'exclude'] as const) {
      view[key] = (arg) =>
        scoped(
          selection[key](
            (typeof arg === 'function' ? arg : arg.filter) as unknown as Parameters<
              RuntimeContext['intersect']
            >[0],
          ),
        )
    }

    view.extend = (meta = {}) => scoped(selection.extend(meta))
    view.isolate = (name, label) => scoped(selection.isolate(serviceKey(selection, name), label))
    view.intercept = (name, config) => scoped(selection.intercept(name as never, config as never))
    view.set = (name, service) => {
      const key = serviceKey(selection, name)
      return selection.set(key, key === name || service == null ? service : { read: () => service })
    }
    const readService = (name: string) =>
      scopedModel(name, selection.get(availability(name))?.read())
    const clients = new WeakMap<object, PluginContext['http']>()
    const client = () => {
      const service = readService('http') ?? selection.get('http')
      if (!service) return undefined
      if (!clients.has(service)) clients.set(service, httpFor(selection, service))
      return clients.get(service)
    }
    const handles = new WeakMap<object, any>()
    Object.defineProperty(view, 'http', {
      get: () => {
        const base = client()
        if (!base) return base
        if (!handles.has(base)) {
          const stale = () => Promise.reject(new Error('原 HTTP 服务已不可用'))
          handles.set(base, new Proxy(base, {
            apply: (_, receiver, args) => client() === base ? Reflect.apply(base, receiver, args) : stale(),
            get(target, prop) {
              const value = Reflect.get(target, prop)
              if (typeof value !== 'function') return client() === base ? value : undefined
              return new Proxy(value, {
                apply(_, _receiver, args) {
                  return client() === base ? Reflect.apply(value, base, args) : stale()
                },
                get(_, key) {
                  return client() === base ? Reflect.get(value, key) : undefined
                },
              })
            },
          }))
        }
        return handles.get(base)
      },
    })
    Object.defineProperty(view, 'database', {
      get: () => readService('database') ?? selection.get('database'),
    })
    view.get = (name) => {
      if (name === 'http' || name === 'database' || name === 'model') return view[name] as any
      return (readService(name) ??
        selection.get(name) ??
        (ctx.services.has(name) ? null : ctx.get(name))) as any
    }
    view.provide = (name, service) => {
      const key = serviceKey(selection, name)
      return selection[RuntimeContext.isolate][key] !== native.app[RuntimeContext.isolate][key]
        ? view.set(name, service)
        : ctx.provide(name, service)
    }
    return new Proxy(view, {
      has(target, key) {
        return (
          Reflect.has(target, key) ||
          Reflect.has(selection, key) ||
          (typeof key === 'string' && selection.get(availability(key)) != null)
        )
      },
      get(target, key, receiver) {
        if (Reflect.has(target, key)) return Reflect.get(target, key, receiver)
        if (typeof key === 'string' && selection.get(availability(key))) return readService(key)
        const service = typeof key === 'string' ? selection.get(key) : undefined
        if (service != null) return service
        const member = Reflect.get(selection, key, selection)
        return typeof member === 'function' ? member.bind(selection) : member
      },
    })
  }

  const view = scoped(native)
  if (['memory', 'mood', 'voice'].includes(api.id)) {
    installAccountState(view, {
      adapterInstanceOf: api.adapterInstanceOf,
      dataDir: (...parts) => api.dataDir(...parts),
      tempDir: (...parts) => api.tempDir(...parts),
      onPluginDispose: (fn) => api.onDispose(fn),
      registerScopeDisposer: api.registerScopeDisposer,
    })
  }
  return view
}

export function parseSignature(signature: string): {
  name: string
  args: CommandArg[]
} {
  const text = String(signature || '').trim()
  const match = text.match(/^(\S+)\s*([\s\S]*)$/)
  const name = match?.[1] || text
  const rest = match?.[2] || ''
  const args: CommandArg[] = []
  const token = /<([^>]+)>|\[([^\]]+)\]/g
  let hit: RegExpExecArray | null
  while ((hit = token.exec(rest))) {
    const body = String(hit[1] ?? hit[2] ?? '').trim()
    if (!body) continue
    const [argName, argType] = body.split(':')
    args.push({
      name: argName.trim(),
      type: String(argType || 'string').trim(),
      required: Boolean(hit[1]),
    })
  }
  return { name, args }
}

export function parseValues(args: CommandArg[], raw: string): any[] {
  if (!args.length) return []
  const out: any[] = []
  let rest = String(raw ?? '').trim()
  for (const arg of args) {
    if (!rest) {
      out.push(undefined)
      continue
    }
    if (arg.type === 'text') {
      out.push(rest)
      rest = ''
      continue
    }
    const match = rest.match(/^(\S+)\s*([\s\S]*)$/)
    const value = match?.[1] ?? ''
    rest = String(match?.[2] ?? '').trim()
    out.push(arg.type === 'number' ? (value === '' ? undefined : Number(value)) : value)
  }
  return out
}
function normalizeCommandSignature(signature: string): string {
  return String(signature ?? '').trim()
}

function normalizeAliasName(raw: string): string {
  return String(raw ?? '').trim()
}
