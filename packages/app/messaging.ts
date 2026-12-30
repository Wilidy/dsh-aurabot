import { withRenderTarget } from '../../src/core/module/context/execution.ts'
import { MissingVoiceRenderer } from '../../src/core/message/element/voice-element.ts'
import { migrateSessionTitles } from '../modules/chat/session/ownership.ts'
import { createOwnerPairing } from '../../src/core/bot/owner-pairing.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { createBotProfiles } from '../../src/core/store/bot-profiles.ts'
import { createSessionStore } from '../modules/chat/store/sessions.ts'
import { createChatEngines, createChatHub } from './runtime/chat-engine.ts'
import { createOutboundRuntime } from './runtime/outbound.ts'
import { createMessageCounts } from './runtime/message-counts.ts'
import { createTransport } from './runtime/transport.ts'
import { createMessageFeed, registerMessageFeed } from './runtime/message-feed.ts'
import { createChatGateway } from './runtime/chat-gateway.ts'
import { canDelegate, commandKey } from '../../src/chat/policy/rules/delegation.ts'
import { createLocal } from '../../src/local/index.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { childGuard, hostProgram } from '../modules/chat/subagent/policy.ts'
import { listHostModels } from '../../src/core/llm/catalog.ts'
import { credentialFailure, resetModelAvailability } from '../../src/core/llm/availability.ts'
import { askModel, type AskModelOptions } from '../../src/core/llm/index.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { ownerRoom, setOwnerBots } from '../../src/core/config/owners.ts'
import { dataDir, ensureDir } from '../../src/core/store/index.ts'
import { sessionStreamProxy } from '../../src/core/llm/usage/proxy.ts'
import { createContextUsage } from '../../src/core/llm/usage/context.ts'
import { usageOwner } from '../../src/core/llm/usage/usage.ts'
import { currentPersonaText } from '../../src/persona/personas.ts'
import { createPersonaAttention } from '../../src/chat/persona-attention.ts'
import { roomOf } from '../../src/core/bot/room.ts'
import { createHttp } from './http.ts'
import { PREFIX } from './app-info.ts'
import type { AppEnvironment } from './environment.ts'

export function createMessaging(environment: AppEnvironment) {
  const {
    ctx, logger, log, app, getConfig, filter, onRunning, personaMemoryRuntime, setConfig,
  } = environment

  const messageCounts = createMessageCounts(dataDir(), logger.child('stats'))
  const messageFeed = createMessageFeed(() => getConfig().local.ffmpegPath)
  onRunning(() => messageFeed.clear, '实时消息')
  const attention = createPersonaAttention()
  // The sandbox and live engines share this scheduler. The bot switch can
  // stop and restart external services without unloading the plugin.
  ctx.effect(() => attention.dispose, 'aurabot: 人格注意力')
  const sendEvents = createSendEvents(
    (name, data) => app.mods && !app.mods.canSend(data)
      ? Promise.resolve(true)
      : app.mods?.claim(name, data) ?? Promise.resolve(false),
    async (name, data) => {
      messageFeed.sent(data)
      try {
        await recordSent(data)
      } catch (error) {
        logger.warn('记录已发送消息失败', String(error))
      }
      messageCounts.sent(data.elements)
      app.mods?.emit(name, data)
    },
  )
  const directory = createIdentityDirectory(
    () => {
      ensureDir(dataDir())
      return dataDir('identity.sqlite')
    },
    getConfig,
    (owners) => setConfig({ ...getConfig(), owners }),
    () => app.hub?.recheckTasks?.(),
  )
  const botProfiles = createBotProfiles()
  const pairing = createOwnerPairing(getConfig, setConfig, logger.child('owner').info)
  const gateway = createChatGateway({
    directory,
    ctx,
    logger,
    getConfig,
    personaMemoryRuntime,
    engines: () => engines,
    matching: input => (app.mods?.chatInstances() ?? []).filter(item => app.mods.accepts(item.key, input)),
    basic: session => {
      const selected = app.mods?.basicPolicy(session)
      if (!selected) return
      const { policy, lifetime } = selected
      if (!policy.modelInstance) {
        log.warn('没有可响应的模型，请在当前分组或上级分组启用模型插件')
        return Promise.resolve()
      }
      const account = session.bot.selfId
      const persona = policy.personaInstance ? policy.personaId || app.cfg.persona.current : ''
      const system = persona ? currentPersonaText(persona) : ''
      return askModel(ctx, {
        cfg: app.cfg, text: session.content, system,
        module: 'chat', usageContext: { target: session.target, persona: system },
        model: policy.model, signal: lifetime,
      }).then(async text => {
        if (!text?.trim() || lifetime?.aborted || session.bot.selfId !== account ||
            adapterRegistry.get(session.bot.id, session.bot.platform) !== session.bot ||
            app.mods?.basicPolicy(session)?.policy.signature !== policy.signature) return
        if (persona) await attention.speak(persona, '', account, () => session.send(text))
        else await session.send(text)
      }).catch(error => { if (!lifetime?.aborted) log.warn('基础问答失败', error.message) })
    },
    claimReply: (chat, userId, text) =>
      app.dangerGuard?.handleReply(chat, userId, text) ||
      app.approvalRelay?.handleReply(chat, userId, text),
  })
  const { flushOutbox } = gateway
  const { botRegistry, adapterRegistry, pipeline, dispatchInbound, recordSent, recentSent, closeQuoteHistory } =
    createTransport({
      filter,
      pairing,
      directory,
      database: () => app.mods?.services.get('database'),
      getConfig,
      log: logger.child('adapter'),
      speak: async (text) => {
        const voice = await tts.speak(text)
        return typeof voice === 'string' ? voice : String(voice?.file ?? '')
      },
      emit: (event, payload) => app.mods?.emit(event, payload),
      hasListeners: (event) => app.mods?.hasListeners(event) ?? false,
      emitAsync: (event, data) => app.mods?.emitAsync(event, data) ?? Promise.resolve(),
      sendEvents,
      commandFolders: key => app.mods?.commandFolders?.(key) ?? [],
      acceptsGroup: input => app.mods?.accepts(undefined, input) ?? true,
      canSend: input => app.mods?.canSend(input) ?? true,
      onReceive: messageFeed.receive,
      beforeMessage: (bot, message) => {
        if (message.userId !== bot.selfId) {
          messageCounts.stats.bump('received')
          messageCounts.activity.record('received', bot.platform, message.userId)
        }
        return gateway.beforeMessage(bot, message)
      },
      beforeEvent: (event, data, bot, enqueue) =>
        gateway.beforeEvent(event, data, bot, enqueue),
      respond: (session) => {
        const claimed = withRenderTarget(session, () => gateway.respond(session, adapterRegistry))
        return claimed ? claimed.result : app.mods?.emitAsync('llm', session)
      },
    })

  onRunning(() =>
    adapterRegistry.onChange(() => {
      const liveConnections = adapterRegistry.connections()
      void botProfiles.sync(liveConnections)
    }),
  )
  onRunning(() => botRegistry.on('online', (bot) => app.mods?.emit('bot/online', bot)))
  onRunning(() =>
    botRegistry.on('offline', (bot, reason) => app.mods?.emit('bot/offline', bot, reason)),
  )
  ctx.effect(() => () => adapterRegistry.stopAll(), 'aurabot: 适配器下线')

  const local = createLocal({ getConfig, log: logger })
  const mutes = () => app.mods?.services.get('mutes') ?? null
  pipeline.setGrant((session, info) => canDelegate(getConfig(), session, commandKey(info)))

  async function listModels() {
    if (!app.runtime || !app.cfg.enabled) return []
    const current = app.runtime
    const out = await listHostModels(ctx)
    if (current.signal.aborted) return []
    app.modelCache = out
    return out
  }

  onRunning(() => {
    const refresh = () => void listModels().catch(() => {})
    let timer = setTimeout(refresh, 3000)
    timer.unref?.()
    const invalidate = () => {
      resetModelAvailability(ctx)
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
      timer.unref?.()
    }
    const events = ['llm/adapters-updated', 'llm/models-updated', 'credentials/reference-updated', 'credentials/record-updated']
    const off = events.map((name) => ctx.on(name, invalidate))
    return () => {
      clearTimeout(timer)
      for (const dispose of off) dispose?.()
    }
  })

  const use = (id) => app.mods?.use(id) || null
  const stickersFor = (bot, owner?: string) => {
    const library = () => {
      const account = bot()
      return account?.selfId ? app.mods?.use('stickers', owner)?.of?.(account) : undefined
    }
    return {
      match: (q) => library()?.match(q) ?? null,
      elementFor: (it) => library()?.elementFor(it) ?? null,
      markUsed: (md5) => library()?.markUsed(md5),
      pickForReply: (t) => library()?.pickForReply(t) ?? null,
      collect: async (el, chatId, current) =>
        library()?.collect(el, chatId, current) ?? { ok: false, reason: '表情包模块关着' },
      library: () => library()?.library() ?? { items: [] },
      recognize: (raw: Buffer, hint: string) => library()?.recognize(raw, hint),
      labels: () => library()?.labels,
    }
  }
  const tts = {
    canRender: input => app.mods?.hasRenderer('voice', input) ?? false,
    renderInTransport: () => true,
    speak: async (text, opts?) => {
      const v = app.mods?.use('voice')
      if (!v?.speak) throw new MissingVoiceRenderer('当前没有语音渲染器')
      return v.speak(text, opts)
    },
  }

  const generate = async (options: AskModelOptions): Promise<string> => {
    if (!app.runtime || !app.cfg.enabled) throw Error('机器人总开关已关闭')
    return app.mods.services.require('llm').generate(options)
  }
  onRunning(() =>
    setOwnerBots(
      () => botRegistry.list(),
      (platform, id) => adapterRegistry.instanceOf(platform, id) === sandboxAdapterId,
      (platform, botId, id) => directory.level({ platform, botId, kind: 'user', id }),
    ),
  )
  const engines = createChatEngines({
    active: () => Boolean(app.runtime && app.cfg.enabled),
    registry: botRegistry,
    log: logger.child('chat'),
    ownerChat: () => ownerRoom(getConfig()),
    instances: () => app.mods?.chatInstances() ?? [],
    modules: () => app.mods, getConfig,
    configured: () => app.mods?.configuredChats() ?? [],
    dsh: ctx,
    openStore: (instance, scope) => createSessionStore({ getConfig, scope, instance }),
    create: (bot, scope, binding) =>
      createChatHub({
        binding,
        attention,
        recentSent,
        bot,
        scope,
        resolveBot: (id, platform) => botRegistry.get(id, platform),
        getConfig,
        local,
        ctx,
        logger,
        stickers: stickersFor(bot, binding?.key),
        tts,
        use: id => app.mods?.use(id, binding?.key) ?? null,
        mutes,
        personaMemoryRuntime,
        generate,
        modules: () => app.mods,
        models: () => app.modelCache,
        deniedTools: () => app.bridge?.deniedTools() || [],
      }),
  })
  app.hub = engines.router
  onRunning(() => {
    void migrateSessionTitles(ctx, getConfig, log).catch((error) =>
      log.warn('迁移会话标题失败：' + error.message),
    )
  })
  const contextUsage = createContextUsage(
    () => app.mods.registeredNames(),
    (id) => app.mods.toolCounts(id),
    (id) => {
      const persona = id && app.hub.personaOf(id)
      return persona ? currentPersonaText(persona) : ''
    },
    (id) => usageOwner(id ? app.hub.chatOfSession(id) : ''),
  )
  onRunning(() =>
    ctx.on(
      'llm/stream',
      sessionStreamProxy(
        (id) => childGuard(id)?.chatId || app.hub.chatOfSession(id),
        (id) => ctx.sessions?.get(id)?.header?.parentSession,
        contextUsage.observe,
        (provider, error) => credentialFailure(ctx, provider, error),
        request => ctx.llm.stream(request),
        contextUsage.remember,
        (id, name) => childGuard(id)?.visible?.(name) ?? (!hostProgram(name) || !app.hub.checkChatTool?.(id, name)),
        (chat, input, run) => {
          const room = roomOf(chat)
          if (!room || !input.sessionId || childGuard(input.sessionId)) return run()
          const persona = app.hub.personaOf(input.sessionId)
          const login = botRegistry.get(room.botId, room.platform)?.selfId
          return persona && login ? attention.prepare(persona, chat, login, input.signal, run) : run()
        },
      ),
    ),
  )
  const http = createHttp({ ctx, getConfig, log, prefix: PREFIX, getMods: () => app.mods })
  registerMessageFeed(
    http,
    ctx,
    messageFeed,
    (id, platform) => botRegistry.get(id, platform),
    () => [...attention.workPanels].flatMap((list) => list()),
  )
  const { outbound, wirePolicySources, deliverModule } = createOutboundRuntime({
    getConfig,
    logger,
    hub: app.hub,
    use,
  })

  return {
    messageCounts, directory, botProfiles, pairing, flushOutbox, botRegistry, adapterRegistry,
    pipeline, dispatchInbound, closeQuoteHistory, local, mutes, listModels, use, generate, engines,
    contextUsage, http, outbound, wirePolicySources, deliverModule, attention,
  }
}

export type AppMessaging = ReturnType<typeof createMessaging>
