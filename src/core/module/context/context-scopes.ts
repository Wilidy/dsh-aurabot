import { assertSendable } from './execution.ts'
import { availability, serviceKey, dependencyKeys, matchResponse } from './application.ts'
import { Context as RuntimeContext } from './runtime.ts'
import { stringify } from '../../message/element/element.ts'
import type { ElementSource } from '../../../types/core/element.ts'
import { knownChannel, withSendTarget } from '../../bot/send-events.ts'
import { broadcastMessages } from '../../bot/instance/protocol.ts'
import { assertTarget } from '../../pipeline/target.ts'
import type { BotsAccessor, BotLike } from '../../../types/adapter/bot.ts'
import type { PluginContext, ModuleSendOptions } from '../../../types/plugin/ctx.ts'
import type { Target } from '../../../types/core/target.ts'
import { botCollection } from '../../bot/instance/registry.ts'
import { installAccountState, withActiveBot } from './bot-scope.ts'
import { resolveBotRef, type BotRef } from '../../bot/ref.ts'
import type { KernelApi } from './context-bindings.ts'
import {
  nativeEvent,
  filterSession,
  sessionOfEvent,
  broadcast,
  assignedBroadcast,
} from './context-events.ts'

export function installScopes(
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
