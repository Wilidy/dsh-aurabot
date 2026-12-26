import type { Target } from '../../../src/core/pipeline/target.ts'
import { createBackgroundScope } from './background-scope.ts'
import { inRange } from '../../../src/core/bot/adapter-range.ts'
import { acceptsInbound } from '../../../src/chat/inbound/filter/global-access.ts'
import { executingPlugin, withRenderTarget } from '../../../src/core/module/context/execution.ts'
import { captureTarget } from '../../../src/core/bot/target-scope.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { storedReset } from '../../modules/chat/session/reset.ts'
import type { createSessionStore } from '../../modules/chat/store/sessions.ts'
import { chatPolicy, inChatHistory, type ChatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { hasPendingTasks } from '../../modules/chat/subagent/tasks.ts'
import { currentToolRequest } from '../../modules/chat/subagent/plugin-turn.ts'
import { personaScope, safeId } from '../../../src/persona/personas.ts'
import { createHub, withChatSettings } from '../../modules/chat/index.ts'
import { isSandboxBot, isSandboxRoom } from '../../../src/core/config/owners.ts'
import { adapterChatSettings, type AdapterChat } from '../../../src/core/config/adapter-chat.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import { canResume } from '../../../src/core/pipeline/session.ts'
import { roomKey, roomOf, targetForAccount, targetOfRoom } from '../../../src/core/bot/room.ts'
import { toText, type Element } from '../../../src/core/message/element/element.ts'
import type { SendEvent } from '../../../src/core/bot/send-events.ts'

export type ChatBinding = {
  key: string
  instance?: string
  uuid: string
  lifetime: AbortSignal
  run: <T>(fn: () => T) => T
  service: (name: string) => any
  settings: () => Record<string, any>
  adapterUuid?: (platform: string, botId: string) => string | undefined
  adapterChatFor?: (platform: string, botId: string) => AdapterChat | undefined
  policy?: (input: unknown) => ChatPolicy
}

export function createChatHub({
  binding = undefined as ChatBinding | undefined,
  recentSent,
  scope,
  bot,
  resolveBot,
  local,
  ctx,
  getConfig,
  logger,
  stickers,
  tts,
  modules,
  generate,
  use,
  mutes,
  models,
  deniedTools,
  personaMemoryRuntime,
}) {
  const service = (name: string) => binding ? binding.service(name) : modules()?.services?.get?.(name)
  const hub = createHub({
    instance: binding?.instance,
    instanceUuid: binding?.uuid,
    taskContext: binding && ((room: string, userId: string) => {
      const account = bot()
      const target = targetForAccount(room, account)
      if (!account || !target || !userId || binding.lifetime.aborted) return
      const actor = { type: target.type, channelId: target.id, userId }
      const authority = service('session-authority')?.read(scope, actor)
      const input = { ...actor, target, bot: account, authority }
      const cfg = getConfig()
      if (!acceptsInbound(cfg.inboundAccess, account, actor) ||
          !modules().accepts(binding.key, input)) return
      const adapter = binding.adapterUuid?.(target.platform, target.botId)
      if (!adapter) return
      const policy = binding.policy(input)
      if (policy.modelInstance === null) return
      const persona = safeId(policy.personaId || boundPersona(cfg, target) || 'dafeiyu')
      return {
        route: JSON.stringify([binding.uuid, adapter, persona]),
        persona,
        run(fn: () => unknown) {
          const respond = () => chatPolicy.run(policy, () => personaScope.run(persona, fn))
          const applyTarget = () => captureTarget(target).run(respond)
          return binding.run(() => withRenderTarget(input, () => withChatSettings(room, applyTarget)))
        },
      }
    }),
    acceptHistory: (room, row) => {
      if (!binding) return true
      const account = bot()
      const target = targetForAccount(room, account)
      if (!target || !account || binding.lifetime.aborted) return false
      const userId = String(row.userId || '')
      if (!userId) return false
      const actor = { type: target.type, channelId: target.id, userId }
      if (!acceptsInbound(getConfig().inboundAccess, account,
        target.type === 'private' && userId === account.selfId ? { ...actor, userId: target.id } : actor)) return false
      const authority = service('session-authority')?.read(scope, actor)
      return modules().accepts(binding.key, { ...actor, bot: account, authority })
    },
    scope,
    localApi: local,
    dsh: ctx,
    getConfig: () => {
      const cfg = getConfig()
      const scoped = binding?.instance ? { ...cfg, ext: { ...cfg.ext, chat: binding.settings() } } : cfg
      return adapterChatSettings(scoped, binding?.adapterChatFor?.(scope.platform, scope.botId))
    },
    log: logger.child('chat'),
    bot,
    resolveBot,
    stickers,
    tts,
    asr: () => service('asr') ?? null,
    services: name => service(name) ?? null,
    askModel: generate,
    buildTools: (where, options) => modules().chatTools(where, false, options),
    capabilitiesOf: (id) =>
      typeof modules().capabilitiesOf === 'function' ? modules().capabilitiesOf(id) : [],
    promptBlocks: (kind) => modules()?.promptBlocks(kind) ?? [],
    onActivity: (a) => modules().emit('activity', a),
    onThinking: (chatId, active) => {
      const room = roomOf(chatId)
      if (room?.platform === 'sandbox') use('adapter-sandbox')?.server?.setThinking?.(room.kind, room.id, active)
    },
    memoryScore: (text) => use('memory')?.topicScore?.(text, scope) ?? 0,
    dislikes: (qq) => use('memory')?.dislikes?.(qq, scope) ?? false,
    personMeta: (qq) => use('memory')?.personMeta?.(qq, scope) ?? null,
    chatPace: (chatId) => mutes()?.pace?.(chatId),
    clearMute: (chatId) => mutes()?.clear(chatId),
    isMuted: (chatId) => Boolean(mutes()?.muted(chatId)),
    moodEffects: () => use('mood')?.effects?.(scope) ?? null,
    availableModels: models,
    toolsGeneration: () => (modules() ? modules().generation?.() || 0 : 0),
    hooks: {
      message: (msg) => modules().claim('chat/message', msg),
      recentSent,
      quoteSource: (request) => modules()?.bail('chat/quote-source', request),
      reply: (text, info) => modules().filter('reply', text, info),
      secrets: () => [],
      deniedTools: () => deniedTools(),
      groupDecide: (decision, info) => modules().filter('group/decide', decision, info),
      prompt: (content, info) => modules().filter('prompt', content, info),
      clearTurnReminders: (chatId: string) => modules()?.clearTurnReminders?.(chatId),
      takeTurnReminders: (chatId: string) => modules()?.takeTurnReminders?.(chatId) ?? [],
      items: (items, info) => modules().filter('reply/items', items, info),
      transmit: (send) => {
        if (binding) return binding.run(send)
        const host = modules()
        return host?.running?.('chat') ? host.runAs('chat', send) : send()
      },
      send: (message, info) => modules().filter('chat/before-send', message, info),
      beforeVoice: async (chatId, text) => {
        const account: BotLike = bot()
        const target = targetForAccount(chatId, account)
        if (!account || !target) return { cancelled: false, text }
        const elements: Element[] = [
          {
            type: 'voice',
            attrs: {},
            children: [{ type: 'text', attrs: { content: String(text ?? '') } }],
          },
        ]
        const event: SendEvent = {
          bot: account,
          platform: account.platform,
          botId: account.id,
          type: target.type,
          channelId: target.type === 'private' ? undefined : target.id,
          userId: target.type === 'private' ? target.id : undefined,
          target: { ...target },
          elements,
        }
        if (await modules().claim('before-send', event)) return { cancelled: true, text: '', review: event.review }
        const nextText = event.elements
          .map((el) =>
            el.type === 'voice'
              ? el.children?.length
                ? toText(el.children)
                : String(el.attrs?.content ?? el.attrs?.text ?? '')
              : el.type === 'text'
                ? String(el.attrs?.content ?? '')
                : '',
          )
          .join('')
        return { cancelled: false, text: nextText }
      },
      model: (sel, chat) => {
        const account: BotLike = bot()
        const target = targetForAccount(chat?.chatId, account)
        const self = account?.selfId
        const policy = chatPolicy.getStore()
        const choice = policy ? policy.model : target && self && service('llm')?.config?.model.get(target, self)
        return modules().filterSync('model', choice || sel, chat)
      },
      poke: (ev) => modules().claim('poke', ev),
      journal: (row) => modules()?.emit('chat/log', row),
      deliveryScope: (chatId, personaId, selfId) =>
        bot()?.status === 'online' && bot().selfId === selfId
          ? personaMemoryRuntime.captureDelivery(chatId, personaId, selfId)
          : null,
      delivery: personaMemoryRuntime.confirmDelivery,
    },
  })
  return hub
}

const BY_ROOM = new Set([
  'cleanOutbound',
  'inspectRecentImage',
  'recentMedia',
  'recentImages',
  'stickerElement',
  'taskHandoffs',
  'listAssets',
  'readAsset',
  'recentFiles',
  'stickerOf',
  'deliver',
  'sendText',
  'sendVoice',
  'sendVoiceFile',
  'sendFile',
  'sendSticker',
  'sendImage',
  'sendSegments',
  'noteProactive',
  'runTurnInChat',
  'chatCooldown',
  'turnRunning',
  'resetChat',
  'recentMessagesOf',
  'filterHistory',
  'logChat',
  'noteSaid',
  'saidElsewhereOf',
  'proactiveHistoryOf',
  'recallQuote',
  'joinTopic',
  'leaveTopic',
])
const BY_SESSION = new Set([
  'turnAuthority',
  'turnSendersAllOwner',
  'turnDirectFromOwner',
  'markSlowNotice',
  'turnHasOwner',
  'turnSenders',
  'chatOfSession',
  'personaOf',
  'isOwnedSession',
  'taskRoundState',
  'checkChatTool',
  'lastTextOf',
  'prevTextOf',
  'speakersOf',
])
const BY_CHAT = new Set(['referenceImage', 'pushToSession', 'modelFor'])
const ANY = [
  'ensureDebugSession',
  'debugSay',
  'capture',
  'simulateTurn',
  'maybeReact',
  'checkSendableFile',
  'memoryResetAt',
  'chatLogRevision',
  'isFriend',
  'localTranscribe',
  'ensureWorkspace',
  'forgetChatLog',
  'deleteChatLog',
  'groupName',
  'lastChatAt',
  'selfId',
  'groupNames',
]
const BROADCAST = new Set([
  'recheckTasks',
  'remountAll',
  'refreshFriends',
  'setOutboundGuard',
  'setOutboundEngineResolver',
])

export function createChatEngines({ registry, create, log, ownerChat = () => '', active = () => true,
  modules = undefined, getConfig = undefined,
  instances = undefined as (() => ChatBinding[]) | undefined,
  configured = undefined as (() => string[]) | undefined,
  dsh = undefined,
  openStore = undefined as ((instance?: string, scope?: { platform: string; botId: string }) => ReturnType<typeof createSessionStore>) | undefined,
}) {
  const hubs = new Map<string, any>()
  const current = new AsyncLocalStorage<ChatBinding>()
  const background = modules && createBackgroundScope({ registry, modules, getConfig, current })
  function routedRoom(target, origin = undefined) {
    const route = background?.(target, origin)
    if (!route) return
    const hub = hubFor(route.bot, route.binding)
    if (hub) return { ...route, hub }
  }
  const owners = new WeakMap<object, ChatBinding>()
  const resolve = () => current.getStore() ?? instances?.().find(item => !item.instance)
  const keyOf = (platform: string, id: string, binding = resolve()) =>
    JSON.stringify([platform, id, binding?.uuid])
  const bound = new Map<AbortSignal, { keys: Set<string>; release: () => void }>()
  function attach(binding: ChatBinding, key: string) {
    const signal = binding.lifetime
    let entry = bound.get(signal)
    if (!entry) {
      const keys = new Set<string>()
      const release = () => {
        signal.removeEventListener('abort', release)
        bound.delete(signal)
        for (const key of keys) {
          const hub = hubs.get(key)
          hubs.delete(key)
          try { hub?.dispose() } catch (error) { log.warn('清理聊天实例失败', String(error)) }
        }
      }
      bound.set(signal, entry = { keys, release })
      signal.addEventListener('abort', release, { once: true })
    }
    entry.keys.add(key)
  }
  function hubFor(bot: BotLike | undefined, binding = resolve()) {
    if (!bot || !active() || (instances && !binding) || binding?.lifetime.aborted) return undefined
    const key = keyOf(bot.platform, bot.id, binding)
    let hub = hubs.get(key)
    if (!hub) {
      const raw = create(() => registry.get(bot.id, bot.platform), {
        platform: bot.platform,
        botId: bot.id,
      }, binding && {
        ...binding,
        run: fn => current.run(binding, () => binding.run(fn)),
      })
      hub = binding ? new Proxy(raw, {
        get(target, property) {
          const value = Reflect.get(target, property)
          if (typeof value !== 'function' || property === 'dispose') return value
          return (...args: unknown[]) => current.run(binding, () => binding.run(() => {
            const run = () => value.apply(target, args)
            if (!binding.policy || (property !== 'onMessage' && property !== 'onNotice')) return run()
            const policy = binding.policy(property === 'onNotice' ? { bot, payload: args[0] } : args[0])
            if (policy.modelInstance === null) {
              log.warn('没有可响应的模型，请在当前分组或上级分组启用模型插件')
              return
            }
            return chatPolicy.run(policy, () => policy.personaId ? personaScope.run(policy.personaId, run) : run())
          }))
        },
      }) : raw
      hubs.set(key, hub)
      if (binding) {
        owners.set(hub, binding)
        attach(binding, key)
      }
      log.info('对话引擎接入 ' + key)
    }
    return hub
  }
  function restoreTasks(account?: BotLike, owner?: string) {
    if (!active() || !instances) return
    const bots = account ? [account] : registry.list()
    for (const binding of instances()) {
      if (owner && binding.key !== owner) continue
      for (const bot of bots) {
        if (bot.status !== 'online' || !bot.selfId || hubs.has(keyOf(bot.platform, bot.id, binding))) continue
        try {
          if (hasPendingTasks({ platform: bot.platform, botId: bot.id }, binding.instance))
            hubFor(bot, binding)
        } catch (error) {
          log.warn('恢复定时任务失败', binding.key, String(error))
        }
      }
    }
  }
  const all = () => [...hubs.values()]
  function resetTargets(account) {
    if (!account || current.getStore()?.lifetime.aborted || !active()) return []
    const bot = registry.get(account.botId, account.platform)
    if (!configured || !openStore) return [hubFor(bot)].filter(Boolean)
    const bindings = instances?.() ?? []
    return configured().map(instance => {
      const binding = bindings.find(item => (item.instance || '') === instance)
      const live = binding && hubs.get(keyOf(account.platform, account.botId, binding))
      if (live) return live
      const store = storedReset(openStore(instance, account), dsh, log)
      return {
        resetSessions: store.resetSessions,
        resetPersonChat(id, cutoff) {
          store.resetChat(roomKey({ ...account, type: 'private', id: String(id) }), cutoff)
          return { ok: true }
        },
      }
    })
  }
  function ofRoom(chatId) {
    const room = roomOf(chatId)
    if (!room || current.getStore()?.lifetime.aborted) return undefined
    return (
      hubs.get(keyOf(room.platform, room.botId)) ?? hubFor(registry.get(room.botId, room.platform))
    )
  }
  function ofSession(sessionId) {
    if (current.getStore()?.lifetime.aborted) return undefined
    for (const hub of hubs.values()) {
      if (hub.bot()?.id && hub.chatOfSession(sessionId)) return hub
    }
    const bots = registry.list()
    for (const binding of instances?.() ?? [undefined]) {
      let cold = bots.filter(bot => !hubs.has(keyOf(bot.platform, bot.id, binding)))
      if (!cold.length) continue
      if (openStore) {
        const account = openStore(binding?.instance).accountForSession(sessionId)
        cold = cold.filter(bot => bot.platform === account?.platform && bot.id === account?.botId)
      }
      for (const bot of cold) {
        const hub = hubFor(bot, binding)
        if (hub?.chatOfSession(sessionId)) return hub
      }
    }
  }
  const ofChat = (chat) => ofRoom(typeof chat === 'string' ? chat : chat?.chatId)
  const any = () => {
    const binding = resolve()
    if (binding?.lifetime.aborted) return
    return all().find(hub => owners.get(hub)?.lifetime === binding?.lifetime) ?? hubFor(registry.list()[0], binding)
  }
  function backgroundHub(target?) {
    if (target) {
      if (isSandboxBot(target)) return
      return hubFor(registry.get(target.botId, target.platform))
    }
    const bots = registry.list().filter((bot) => !isSandboxBot(bot))
    const owner = roomOf(ownerChat())
    return hubFor(
      bots.find((bot) => bot.platform === owner?.platform && bot.id === owner.botId) ??
        bots.find((bot) => bot.status === 'online') ?? bots[0],
    )
  }
  const backgroundEngines = () => all().filter((hub) => !isSandboxBot(hub.scope))
  const subagentHub = () => {
    const request = currentToolRequest()
    return request ? ofSession(request.sessionId) : backgroundHub()
  }
  const routed =
    (pick, name) =>
    (key, ...rest) => {
      const hub = pick(key)
      return hub ? hub[name](key, ...rest) : undefined
    }
  const VALUES = new Set([
    'lastOwnerChatAt',
    'lastBotToOwner',
    'scope',
    'lastChatAt',
    'selfId',
    'groupNames',
  ])
  const SPECIAL = [
    'resetSessions',
    'receiveOwnerMessage',
    'onSessionEvent',
    'onMessage',
    'onNotice',
    'busy',
    'sessions',
    'sessionHealth',
    'stats',
    'flushOutbox',
    'dispose',
    'lastPrivateAt',
    'runSystemTurn',
    'backgroundScope',
    'matchingPersonas',
    'subagentFor',
    'runSubagentTurn',
    'systemSessionCooldown',
    'readChatLog',
    'chatLogOf',
    'chatLogDays',
    'ensureChatLog',
    'resetPersonChat',
  ]
  const names = () => [
    ...new Set([
      ...BY_ROOM,
      ...BY_SESSION,
      ...BY_CHAT,
      ...BROADCAST,
      ...SPECIAL,
      ...VALUES,
      ...ANY,
      ...Object.keys(any() ?? {}),
    ]),
  ]
  const router = new Proxy(
    {},
    {
      ownKeys: () => names(),
      getOwnPropertyDescriptor: (_target, prop) => {
        const name = String(prop)
        if (!names().includes(name)) return undefined
        const value = VALUES.has(name) ? router[name] : (...args) => router[name]?.(...args)
        return { configurable: true, enumerable: true, writable: false, value }
      },
      get(_target, prop) {
        const name = String(prop)
        if (name === 'matchingPersonas' && modules && instances)
          return (target: Target, selfId: string, sender = '') => {
            const bot = registry.get(target.botId, target.platform)
            const cfg = getConfig()
            const host = modules()
            if (!selfId || !bot || bot.selfId !== selfId || !cfg.enabled || !host || !active()) return []
            const userId = target.type === 'private' ? target.id : sender
            const actor = { type: target.type, channelId: target.id, userId }
            if (!inRange(cfg.adapterRanges?.[bot.id], target.type, target.id) ||
                !acceptsInbound(cfg.inboundAccess, bot, actor)) return []
            const selected = new Set<string>()
            const bound = current.getStore()
            const uuid = chatPolicy.getStore()?.chatUuid
            const caller = executingPlugin()
            if (caller?.stopped) return []
            for (const binding of instances()) {
              if (binding.lifetime.aborted || !binding.policy || (uuid && uuid !== binding.uuid) ||
                  (bound && binding.lifetime !== bound.lifetime)) continue
              const authority = userId ? binding.service('session-authority')?.read(target, actor) : undefined
              const input = { ...actor, bot, target, authority }
              withRenderTarget(input, () => {
                if (!host.accepts(caller?.key, input) || !host.accepts(binding.key, input)) return
                const policy = binding.policy(input)
                selected.add(policy.personaId || cfg.persona.current || 'dafeiyu')
              })
            }
            return [...selected]
          }
        if (name === 'backgroundScope')
          return (target, origin) => background?.(target, origin)?.scope
        if (name === 'modelFor' && background)
          return chat => {
            const target = chat?.roomTarget ?? targetOfRoom(chat?.chatId)
            if (!target) return ofChat(chat)?.modelFor(chat)
            const route = routedRoom(target)
            return route?.run(() => route.hub.modelFor(chat))
          }
        if (name === 'runSystemTurn' || name === 'systemSessionCooldown')
          return (...args) => {
            if (background && name === 'runSystemTurn' && args[3]?.roomTarget) {
              const route = routedRoom(args[3].roomTarget)
              if (!route) return Promise.reject(Error('没有可执行后台任务的非沙盒机器人或目标分组不允许'))
              return route.run(() => route.hub.runSystemTurn(...args))
            }
            const hub = backgroundHub(name === 'runSystemTurn' ? args[3]?.roomTarget : undefined)
            if (name === 'systemSessionCooldown') return hub?.systemSessionCooldown(...args) ?? null
            if (!hub) return Promise.reject(Error('没有可执行后台任务的非沙盒机器人'))
            return hub.runSystemTurn(...args)
          }
        if (name === 'runTurnInChat')
          return async (room, prompt, opts) => {
            if (isSandboxRoom(room)) return { ok: false, reason: 'disabled' }
            if (opts && Object.hasOwn(opts, 'session')) {
              const session = opts.session
              if (!canResume(session) || roomKey(session.target) !== room || session.type !== 'private' ||
                  Object.keys(opts).some(k => k !== 'session') || !String(prompt || '').trim())
                return { ok: false, reason: 'invalid-session' }
              const result = await withChatSettings(room, () => session.execute('【后台续办】' + prompt))
              return { ok: result.handled && !result.error, reason: result.error, by: result.by }
            }
            if (background) {
              const route = routedRoom(targetOfRoom(room), opts?.revisit?.origin)
              if (!route) return { ok: false, reason: 'disabled' }
              return route.run(() => route.hub.runTurnInChat(room, prompt, opts))
            }
            return withChatSettings(room, () => ofRoom(room)?.runTurnInChat(room, prompt, opts))
          }
        if (name === 'runRoomSystemTurn' || name === 'roomSystemCooldown')
          return (room, ...args) => {
            if (isSandboxRoom(room)) {
              if (name === 'roomSystemCooldown') return null
              return Promise.reject(Error('沙盒不执行后台任务'))
            }
            if (background) {
              const target = targetOfRoom(room)
              const route = routedRoom(target)
              if (name === 'roomSystemCooldown') return route?.run(() => route.hub.systemSessionCooldown(...args)) ?? null
              if (!route) return Promise.reject(Error('目标会话已失效或分组不允许'))
              return route.run(() => route.hub.runSystemTurn(args[0], args[1], args[2], { ...args[3], roomTarget: target }))
            }
            const hub = ofRoom(room)
            if (!hub) throw Error('此机器人没有可用的聊天引擎')
            return withChatSettings(room, () =>
              hub[name === 'runRoomSystemTurn' ? 'runSystemTurn' : 'systemSessionCooldown'](
                ...args,
              ),
            )
          }
        if (name === 'receiveOwnerMessage')
          return async (room, options) => {
            const hub = ofRoom(room)
            if (!hub)
              throw Object.assign(new Error('会话不存在'), { status: 404, code: 'chat_not_found' })
            return withChatSettings(room, () => hub.receiveOwnerMessage(room, options))
          }
        if (BY_ROOM.has(name))
          return (room, ...args) =>
            withChatSettings(room, () => ofRoom(room)?.[name](room, ...args))
        if (name === 'chatOfSession')
          return (sessionId) => ofSession(sessionId)?.chatOfSession(sessionId) ?? ''
        if (name === 'runSubagentTurn')
          return (...args) => {
            const hub = subagentHub()
            if (!hub) return Promise.reject(Error('没有可用的聊天引擎'))
            return hub.runSubagentTurn(...args)
          }
        if (name === 'subagentFor')
          return (moduleId) => (...args) => {
            const hub = subagentHub()
            if (!hub) throw Error('没有可用的聊天引擎')
            return hub.subagentFor(moduleId)(...args)
          }
        if (BY_SESSION.has(name)) return routed(ofSession, name)
        if (BY_CHAT.has(name)) return routed(ofChat, name)
        if (BROADCAST.has(name))
          return (...args) => {
            let out
            for (const hub of all()) out = hub[name](...args)
            return out
          }
        if (name === 'onSessionEvent')
          return (session, event) => {
            if (current.getStore()?.lifetime.aborted) return
            for (const hub of all()) hub.onSessionEvent(session, event)
          }
        if (name === 'ensureDebugSession' || name === 'debugSay')
          return async (...args) => {
            const hub = ofRoom(ownerChat())
            return hub ? hub[name](...args) : { ok: false, message: '请选择已接入的主人机器人' }
          }
        if (name === 'memoryResetAt')
          return (id, account) => (ofRoom(ownerChat()) || any())?.memoryResetAt(id, account) || 0
        if (name === 'resetPersonChat')
          return (id, account) => {
            const targets = resetTargets(account ?? (ofRoom(ownerChat()) || any())?.scope)
            if (!targets.length) return { ok: false, message: '没有可用的聊天引擎' }
            if (targets.some(hub => hub.personBusy?.(id)))
              return { ok: false, message: '该私聊正在回复，请等这轮结束后再清理' }
            const cutoff = Date.now()
            for (const hub of targets) {
              const result = hub.resetPersonChat(id, cutoff)
              if (!result.ok) return result
            }
            return { ok: true }
          }
        if (name === 'resetSessions')
          return async account => {
            const targets = resetTargets(account)
            if (!targets.length) return { ok: false, message: '没有可用的聊天引擎' }
            if (targets.length === 1) return targets[0].resetSessions(account)
            if (targets.some(hub => hub.busy?.()))
              return { ok: false, message: '该机器人正在处理会话，请稍后重试' }
            const results = await Promise.all(targets.map(hub => hub.resetSessions(account)))
            return results.find(result => !result.ok) ?? {
              ok: true, message: '已处理 ' + results.length + ' 份聊天配置，下一条消息会开启新会话',
            }
          }
        if (name === 'onMessage')
          return (session, deleted) => hubFor(session.bot)?.onMessage(session, deleted)
        if (name === 'onNotice') return (bot, notice) => hubFor(bot)?.onNotice(notice)
        if (name === 'readChatLog' || name === 'chatLogOf' || name === 'chatLogDays')
          return (...args) => {
            const caller = executingPlugin()
            if (modules && (caller?.moduleId === 'autotelic' || caller?.moduleId === 'chat-tools')) {
              const bound = caller.moduleId === 'chat-tools' ? current.getStore() : undefined
              const key = bound?.key ?? modules().nearestChat(caller.key)
              const binding = instances().find(row => row.key === key)
              if (!binding || (bound && bound.lifetime !== binding.lifetime)) return []
              const hub = all().find(item => owners.get(item)?.lifetime === binding.lifetime) ??
                hubFor(registry.list().find(bot => !isSandboxBot(bot) && bot.status === 'online'), binding)
              const result = hub?.[name](...args) ?? []
              if (name === 'chatLogDays') return result
              const visible = rows => rows.filter(row => inChatHistory(row, binding.uuid, !binding.instance))
              return name === 'readChatLog' ? Promise.resolve(result).then(visible) : visible(result)
            }
            return any()?.[name](...args) ?? []
          }
        if (name === 'ensureChatLog')
          return async (...args) => {
            const targets = all()
            if (!targets.length) {
              const fallback = any()
              if (fallback?.ensureChatLog) await fallback.ensureChatLog(...args)
              return true
            }
            await Promise.all(targets.map((hub) => hub.ensureChatLog?.(...args)))
            return true
          }
        if (name === 'chatLogRevision')
          return () =>
            all().reduce((revision, hub) => revision + 1 + (hub.chatLogRevision?.() ?? 0), 0)
        if (name === 'busy') return () => all().some((hub) => hub.busy())
        if (name === 'sessions')
          return () => {
            const binding = resolve()
            if (binding?.lifetime.aborted) return {}
            return Object.assign({}, ...all().filter(hub =>
              owners.get(hub)?.lifetime === binding?.lifetime).map(hub => hub.sessions()))
          }
        if (name === 'sessionHealth') return () => all().flatMap((hub) => hub.sessionHealth())
        if (name === 'stats')
          return () =>
            all().reduce((sum, hub) => {
              for (const [key, value] of Object.entries(hub.stats()))
                if (typeof value === 'number') sum[key] = (sum[key] || 0) + value
              return sum
            }, {})
        if (name === 'flushOutbox')
          return async (...args) => {
            const total = { sent: 0, dropped: 0, left: 0 }
            for (const hub of backgroundEngines()) {
              const r = await hub.flushOutbox(...args)
              total.sent += r?.sent || 0
              total.dropped += r?.dropped || 0
              total.left += r?.left || 0
            }
            return total
          }
        if (name === 'dispose')
          return () => {
            for (const entry of bound.values()) entry.release()
            for (const hub of all()) hub.dispose()
            hubs.clear()
          }
        if (name === 'lastOwnerChatAt')
          return Math.max(0, ...backgroundEngines().map((hub) => hub.lastOwnerChatAt || 0))
        if (name === 'lastBotToOwner')
          return (
            backgroundEngines()
              .map((hub) => hub.lastBotToOwner)
              .filter(Boolean)
              .sort((a, b) => b.at - a.at)[0] ?? { at: 0, text: '' }
          )
        if (name === 'lastPrivateAt')
          return (userId) => Math.max(0, ...backgroundEngines().map((hub) => hub.lastPrivateAt(userId)))
        const hub = any()
        if (!hub) return undefined
        const value = hub[name]
        return typeof value === 'function' ? value.bind(hub) : value
      },
    },
  )
  const day = (offset: number) => {
    const d = new Date(Date.now() - offset * 86400_000)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  function journalFor(target: Target) {
    const caller = executingPlugin()
    const key = current.getStore()?.key ?? modules?.().nearestChat(caller?.key)
    const binding = instances?.().find(row => row.key === key)
    const bot = registry.get(target.botId, target.platform)
    if (!binding || !bot?.selfId || caller?.stopped ||
        (current.getStore() && current.getStore().lifetime !== binding.lifetime)) return
    const hub = hubFor(bot, binding)
    if (!hub) return
    const selfId = bot.selfId
    return {
      async readChatLog(day: string) {
        const rows = await hub.readChatLog(day)
        if (caller?.stopped || binding.lifetime.aborted || bot.selfId !== selfId ||
            registry.get(target.botId, target.platform) !== bot) return []
        return rows.filter(row => inChatHistory(row, binding.uuid, !binding.instance) && row.selfId === selfId)
      },
      logChat: hub.logChat,
    }
  }
  function timelineHub(target, selfId, persona) {
    if (!background) return ofRoom(roomKey(target))
    const route = routedRoom(target)
    return route && route.scope.selfId === selfId && route.scope.persona === persona ? route.hub : undefined
  }
  const timeline = {
    enabled: () => true,
    read(target, selfId, persona) {
      const room = roomKey(target)
      const hub = timelineHub(target, selfId, persona)
      if (!hub) return { room, busy: false, revision: 0, messages: [] }
      const binding = owners.get(hub)
      const rows = [1, 0]
        .flatMap((n) => hub.chatLogOf(day(n)))
        .filter(
          (row) =>
            inChatHistory(row, binding?.uuid, !binding?.instance) && row.chatId === room &&
            row.text &&
            !row.forgottenAt &&
            row.selfId === selfId && row.personaId === persona,
        )
      const messages = rows.slice(-40).map((row) => ({
        role: (!row.uid && row.who === 'bot') || row.uid === selfId ? 'assistant' : 'user',
        speaker: row.who === 'bot' ? '' : String(row.who || row.uid || ''),
        text: String(row.text),
        at: Number(row.t) || undefined,
      }))
      return {
        room,
        busy: hub.turnRunning(room),
        revision: hub.chatLogRevision(),
        arrival: hub.roomArrival(room),
        messages,
      }
    },
    async record(target, selfId, persona, line) {
      const room = roomKey(target)
      const write = () =>
        timelineHub(target, selfId, persona)?.logChat(
          room,
          line.role === 'assistant' ? 'bot' : line.speaker,
          line.text,
          line.role === 'assistant' ? selfId : '',
          { at: line.at },
        )
      return Boolean(await (persona ? personaScope.run(persona, write) : write()))
    },
  }
  function instanceSessions() {
    const sessions = new Map<string, Record<string, unknown>>()
    for (const hub of all()) {
      const owner = owners.get(hub)
      if (!owner || sessions.has(owner.uuid)) continue
      sessions.set(owner.uuid, hub.sessions())
    }
    return Object.fromEntries(sessions)
  }
  function canContinue(binding: ChatBinding) {
    const owner = current.getStore()
    return !owner || (!owner.lifetime.aborted && owner.lifetime === binding?.lifetime)
  }
  return { router, hubFor, ofRoom, timeline, journalFor, instanceSessions, restoreTasks, canContinue, list: () => all() }
}
