import { hasFullAccess, admitsLevelZero } from '../../config/permissions.ts'
import { addAbortListener } from 'node:events'
import { provideChatPolicy } from '../kernel/chat-policy.ts'
import { fetchImage } from '../../net/index.ts'
import { createPlatformAccountBackend } from '../../../../packages/modules/bilibili/protocol-client.ts'
import { caller } from '../../llm/caller.ts'
import { personaHeader } from '../../../persona/frontmatter.ts'
import { availability } from './application.ts'
import { themeService } from '../../config/plugin-themes.ts'
import { listMembership } from '../../../chat/inbound/filter/global-access.ts'
import type { PluginContext, ThinkOptions } from '../../../types/plugin/ctx.ts'
import { createChatFacade } from './chat-facade.ts'
import type { ContextBindings } from './context-bindings.ts'

export function installContextServices(bindings: ContextBindings, root: () => PluginContext) {
  const { api, extras, existing, native, ctx, value, getter, lifetime, scope, readRoot, runHere } = bindings
  const services = extras.services
  const modelCall = (key: PropertyKey, args: any[], invoke: (...args: any[]) => any) =>
    caller.run(api.instanceId ?? api.id, () => {
      const index = key === 'generate' || key === 'ask' ? 0 :
        key === 'polish' || key === 'rewrite' || key === 'summarize' ? 1 : -1
      if (index < 0) return invoke(...args)
      const options = index === 0 && typeof args[0] === 'string' ? { text: args[0] } : args[index]
      return scope.run(async signal => {
        args[index] = { ...options, signal }
        const pending = Promise.withResolvers<unknown>()
        const listener = addAbortListener(signal, () => pending.reject(signal.reason))
        try {
          Promise.resolve(invoke(...args)).then(pending.resolve, pending.reject)
        } catch (error) {
          pending.reject(error)
        }
        return pending.promise.finally(() => listener[Symbol.dispose]())
      }, options?.signal)
    })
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
                return modelCall(key, args, (...input) => method.apply(provider, input))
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
    if (session.authority === 0 && !admitsLevelZero(readRoot())) return 'blacklisted'
    const membership = listMembership(readRoot().inboundAccess, session.bot, session)
    return membership === 'blacklisted' ? membership : hasFullAccess(session.authority) ? 'owner' : membership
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
    return scopedModel('llm', services?.get('llm') ?? extras.llm ?? services?.require('llm'))
  }
  value('llm', {
    get config() {
      return textModel().config
    },
    generate: (...args) => textModel().generate(...args),
    polish: (...args) => textModel().polish(...args),
    rewrite: (...args) => textModel().rewrite(...args),
    summarize: (...args) => textModel().summarize(...args),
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
  value('ask', (options: any) => {
    api.assertActive?.()
    return modelCall('ask', [options], input => api.ask(input))
  })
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
        fetchImpl: (url, init) => root().http!.fetch(String(url), init),
      })
    }),
  })
  // Built-in tools alone may request scoped edits. The public plugin config still hides filter rules.
  if (api.source === 'builtin' && api.id === 'chat-tools' && api.core.modules?.scopeControl)
    Object.defineProperty(ctx, 'scopeControl', { value: () => {
      api.assertActive?.()
      return api.core.modules.scopeControl()
    } })
  value('turnFromOwner', (sessionId: string) => api.turnFromOwner(sessionId))
  value('text', api.text)
  value('tempDir', (...parts: string[]) => api.tempDir(...parts))
  value('dataDir', (...parts: string[]) => api.dataDir(...parts))

  value('createPlatformAccountBackend', () => createPlatformAccountBackend(root()))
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
  return { services, scopedModel }
}
