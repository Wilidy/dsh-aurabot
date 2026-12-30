import { linkReceipt, recordStep } from '../../../src/core/message/receipt.ts'
import { commandAllowed } from '../../../src/core/config/access-policy.ts'
import { inboundFromEvent } from '../../../src/core/message/satori/event.ts'
import type { MessageEvent } from '../../../src/types/core/session.ts'
import { captureTarget } from '../../../src/core/bot/target-scope.ts'
import { inRange } from '../../../src/core/bot/adapter-range.ts'
import { renderComponents } from '../../../src/core/module/context/application.ts'
import { currentSendSession } from '../../../src/core/bot/send-events.ts'
import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { accountOwners } from '../../../src/core/config/owners.ts'
import { hasFullAccess, admitsLevelZero, permits } from '../../../src/core/config/permissions.ts'
import { canDelegate, commandKey } from '../../../src/chat/policy/rules/delegation.ts'
import { oneBotAccountId, oneBotModule } from '../../../src/core/config/state/onebot.ts'
import type { IdentityDirectory } from '../../../src/core/store/identity.ts'
import { ownerCode, type OwnerPairing } from '../../../src/core/bot/owner-pairing.ts'
import { createInboundFilter, defaultInboundAccess, listMembership } from '../../../src/chat/inbound/filter/global-access.ts'
import { isDeepStrictEqual } from 'node:util'
import { h, isElement, normalize, toText } from '../../../src/core/message/element/element.ts'
import type { createSendEvents } from '../../../src/core/bot/send-events.ts'
import { platformNotice } from '../../../src/core/pipeline/notice.ts'
import { dataDir, ensureDir } from '../../../src/core/store/index.ts'
import { createQuoteHistory, type MessageDeletion } from '../../../src/core/pipeline/quotes.ts'
import { AdapterRegistry } from '../../../src/core/bot/adapter/registry.ts'
import { wrapAdapterBot } from '../../../src/core/bot/instance/bot.ts'
import { BotRegistry } from '../../../src/core/bot/instance/registry.ts'
import { Pipeline } from '../../../src/core/pipeline/index.ts'
import { commandPrefixesOf } from '../../../src/core/config/global.ts'
import { targetOfBot } from '../../../src/core/bot/index.ts'
import { inboundSession } from '../../../src/core/pipeline/session.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { personaScope, sessionWakeWords } from '../../../src/persona/personas.ts'
import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { ConnectedBot as BotLike } from '../../../src/types/adapter/protocol.ts'
import type { LlmHandler } from '../../../src/types/plugin/pipeline.ts'
import type { AurabotConfig } from '../../../src/core/config/shape/defaults.ts'
import type { AreaLogger } from '../../../src/core/support/log/logger.ts'
import { redact } from '../../../src/core/support/log/redact.ts'
import { addressedToBot } from './addressed-to-bot.ts'
import { containsLinkCode, redeemLinkCode } from '../../../src/core/store/link-codes.ts'

interface TransportOptions {
  filter?: ReturnType<typeof createInboundFilter>
  pairing?: OwnerPairing
  database?: () => import('minato').Database | null
  directory: IdentityDirectory
  getConfig(): AurabotConfig
  log: AreaLogger
  speak(text: string): Promise<string>
  emit(event: string, payload: unknown): void
  hasListeners(event: string): boolean
  emitAsync(event: string, data: unknown): Promise<void>
  sendEvents: ReturnType<typeof createSendEvents>
  commandFolders?: (key: string) => string[]
  acceptsGroup?: (input: unknown) => boolean
  canSend?: (input: unknown) => boolean
  onReceive?(bot: BotLike, message: InboundMessage): void
  beforeMessage(bot: BotLike, message: InboundMessage): unknown
  beforeEvent(event: string, payload: unknown, bot: BotLike,
    enqueue: (work: () => Promise<unknown> | void) => void): boolean | void
  respond: LlmHandler
}

export function createTransport({
  getConfig,
  filter = createInboundFilter(() => getConfig().inboundAccess, () => admitsLevelZero(getConfig())),
  log,
  speak,
  emit,
  pairing,
  directory,
  database,
  beforeMessage,
  hasListeners,
  emitAsync,
  sendEvents,
  commandFolders,
  acceptsGroup = () => true,
  canSend,
  onReceive,
  beforeEvent,
  respond,
}: TransportOptions) {
  let closed = false
  const quotes = createQuoteHistory(
    () => {
      ensureDir(dataDir())
      return dataDir('quotes.db')
    },
    database ?? (() => null),
  )
  const pipeline = new Pipeline({
    allowCommand: (session, info) => commandAllowed(getConfig(), session, info.name, info.instance || info.module, commandFolders) &&
      permits(getConfig(), session.authority, 'commands', session?.target, session?.userId) &&
      (info.authority < 4 || permits(getConfig(), session.authority, 'management') ||
        (session.authority < 4 && canDelegate(getConfig(), session, commandKey(info)))),
    onError: ({ stage, error }) => log.warn('管线 ' + stage + ' 出错', String(error)),
    getCommandOverrides: () => getConfig().commands,
  })

  const tails = new Map<string, Promise<void>>()
  function reserve(bot: BotLike, type: string, channelId: string) {
    const key = JSON.stringify([bot.platform, bot.id, bot.selfId, type, channelId])
    const previous = tails.get(key) ?? Promise.resolve()
    let finish!: () => void
    const done = new Promise<void>((resolve) => { finish = resolve })
    const tail = previous.then(() => done)
    tails.set(key, tail)
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
    return { previous, finish }
  }
  const slots = new WeakMap<object, ReturnType<typeof reserve>>()
  pipeline.onLlm(async (session) => {
    const slot = slots.get(session)
    if (slot) await slot.previous
    try {
      if (!permits(getConfig(), session.authority, 'chat', session?.target, session?.userId)) return recordStep(session, '聊天权限受限')
      return await respond(session)
    } finally {
      slot?.finish()
    }
  })

  const allowed = (_bot: Pick<BotLike, 'platform' | 'id'>): boolean =>
    !closed && getConfig().enabled

  function accepts(bot: BotLike, type: string, id: string) {
    const instance = adapterRegistry.instanceOf(bot.platform, bot.id) || bot.id
    return inRange(getConfig().adapterRanges?.[instance], type, id)
  }

  function hasOwner(bot: BotLike) {
    const instance = adapterRegistry.instanceOf(bot.platform, bot.id)
    if (instance === sandboxAdapterId) return true
    return accountOwners(getConfig(), bot.platform, bot.id).some((owner) => (owner.role ?? 5) === 5)
  }

  function commandRank(bot: BotLike, message: InboundMessage) {
    const scope = { platform: bot.platform, botId: bot.id }
    const rank = directory.authority(scope, message)
    if (hasFullAccess(rank)) return rank
    // A trusted sender can restore a blocked group, but a blocked sender cannot.
    const gate = getConfig().inboundAccess ?? defaultInboundAccess
    if (message.type !== 'private' && listMembership(gate, bot, message) === 'blacklisted' &&
        listMembership({ ...gate, blockedGroups: [] }, bot, message) !== 'blacklisted')
      return directory.level({ ...scope, kind: 'user', id: message.userId })
    return 0
  }

  const deniedPrivate = new WeakMap<BotLike, Map<string, number>>()
  function privateNotice(bot: BotLike, message: InboundMessage, reason: string): undefined {
    if (message.type !== 'private') return
    const times = deniedPrivate.get(bot) ?? new Map<string, number>()
    const now = Date.now()
    if (now - (times.get(reason) || 0) < 60000) return
    times.set(reason, now)
    deniedPrivate.set(bot, times)
    log.warn(`私聊未进入对话 · ${bot.platform}/${bot.id} · ${reason}`)
  }

  const recentQQ = new Map<string, number>()
  function replayedQQ(bot: BotLike, message: InboundMessage) {
    const id = String(message.messageId ?? '').trim()
    if (bot.platform !== 'qq' || !id || id === '0') return false
    const key = JSON.stringify([bot.id, bot.selfId, message.type, message.guildId,
      message.channelId, message.userId, id])
    const now = Date.now()
    if ((recentQQ.get(key) ?? 0) > now) return true
    recentQQ.delete(key)
    recentQQ.set(key, now + 5 * 60_000)
    for (const [old, expires] of recentQQ) {
      if (expires > now && recentQQ.size <= 4096) break
      recentQQ.delete(old)
    }
    return false
  }

  async function dispatchInbound(
    bot: BotLike,
    message: InboundMessage,
    fromAdapter = false,
    event?: MessageEvent,
  ) {
    let slot: ReturnType<typeof reserve> | undefined
    const original = message
    try {
      if (!allowed(bot)) return
      if (!accepts(bot, message.type, message.channelId))
        return privateNotice(bot, message, '该实例未开启私聊，请检查接入范围')
      if (fromAdapter && replayedQQ(bot, message)) return
      const body = message.content?.trim() || toText(message.elements ?? []).trim()
      if (containsLinkCode(body) || (message.elements && containsLinkCode(toText(message.elements)))) {
        const scope = { platform: bot.platform, botId: bot.id }
        if (!fromAdapter || message.type !== 'private' || !hasOwner(bot) || !bot.selfId ||
          bot.platform === 'sandbox' || adapterRegistry.instanceOf(bot.platform, bot.id) === sandboxAdapterId ||
          message.author?.isBot || message.userId === bot.selfId || botRegistry.get(bot.id, bot.platform) !== bot ||
          filter.membership(bot, message) === 'blacklisted' || directory.authority(scope, message) <= 0 ||
          directory.isBot(scope, message.userId) || !acceptsGroup({ ...message, ...scope, bot })) return
        const linked = await redeemLinkCode(directory, body, { platform: bot.platform, id: message.userId })
          .catch(() => false)
        if (linked) await directory.observe(scope, message)
        await bot.sendPrivateMessage(message.userId, linked ? '已关联两个平台的身份，账号权限保持不变。' : '关联失败，请核对平台、验证码和已有身份分组。')
        return
      }
      const code = ownerCode(body) || (message.content && message.elements && ownerCode(toText(message.elements)))
      if (fromAdapter && message.type === 'private')
        pairing?.observePrivate(bot.platform, bot.id, bot.selfId, Boolean(code))
      if (code) {
        if (!fromAdapter || message.type !== 'private' || !pairing?.hasManualTicket(bot.platform, bot.id, bot.selfId)) return
        const scope = { platform: bot.platform, botId: bot.id }
        if (filter.membership(bot, message) === 'blacklisted')
          return privateNotice(bot, message, '绑定主人失败，发送者在黑名单中')
        if (!(directory.authority(scope, message) > 0))
          return privateNotice(bot, message, '绑定主人失败，请检查身份目录是否就绪及发送者权限')
        if (!pairing.redeem(bot.platform, bot.id, bot.selfId, message.userId, code))
          return privateNotice(bot, message, '绑定主人未通过，请检查发送账号并使用本实例最新的有效验证码')
        log.info?.(`绑定主人成功 · ${bot.platform}/${bot.id}`)
        await directory.observe(scope, message)
        await bot.sendPrivateMessage(message.userId, '已绑定此机器人。')
        return
      }
      if (!hasOwner(bot)) return privateNotice(bot, message, '请先使用验证码绑定主人')
      const scope = { platform: bot.platform, botId: bot.id }
      const membership = filter.membership(bot, message)
      if (membership !== 'whitelisted') {
        const rank = commandRank(bot, message)
        if (hasFullAccess(rank)) {
          const cfg = getConfig()
          pipeline.config = {
            commandPrefixes: commandPrefixesOf(cfg),
            middlewareAfterCommand: !!cfg.middlewareAfterCommand,
          }
          const session = inboundSession(bot, message, pipeline, undefined, rank, undefined, event)
          const result = await pipeline.dispatchOwnerCommand(session, async () => {
            await directory.observe(scope, message)
            return allowed(bot) && commandRank(bot, message) === rank
          })
          if (result) return result
        }
        privateNotice(bot, message, membership === 'blacklisted' ? '命中用户黑名单' : '未加入当前机器人的私聊白名单')
        if (membership === 'blacklisted') await directory.observe(scope, message)
        else if (
          addressedToBot(
            bot,
            message,
            getConfig().chat?.triggers?.name === false
              ? []
              : sessionWakeWords(
                  getConfig(),
                  targetOfBot(
                    bot,
                    message.type,
                    message.type === 'private' ? message.userId : message.channelId,
                  ),
                  message.userId,
                ),
          ) &&
          directory.authority(scope, message) >= 4
        ) {
          const preview = message.type === 'private' ? '' : redact(body)
            .replace(/[\r\n\t]+/g, ' ')
            .slice(0, 160)
          log.warn(
            `未回复管理员：会话不在白名单 · ${bot.platform}/${bot.id} · ${message.type === 'private' ? '私聊' : '群组/频道'} ${message.channelId} · 发送者 ${message.userId}`,
            preview,
          )
        }
        return
      }
      slot = reserve(bot, message.type, message.channelId)
      const authority = await directory.observe(scope, message)
      if (fromAdapter && message.type !== 'private')
        void directory.resolveChannelName?.(bot, message.type, message.channelId)
      const nickname = directory.nickname?.({ ...scope, id: message.userId, kind: 'user' })
      if (nickname) message = { ...message, userName: nickname }
      const admittedLevel = () => authority > 0 || (authority === 0 && admitsLevelZero(getConfig()) &&
        directory.isLevelZero(scope, message.userId) && filter.accepts(bot, message))
      if (!admittedLevel()) return privateNotice(bot, message, '用户权限为 0，请检查身份目录')
      const admitted = () => admittedLevel() && acceptsGroup({ ...message, platform: bot.platform, botId: bot.id, bot, authority })
      if (!admitted() || beforeMessage(bot, message)) return
      if (fromAdapter && allowed(bot) && accepts(bot, message.type, message.channelId)) {
        onReceive?.(bot, message)
        linkReceipt(message, original)
        recordStep(original, '会话准入通过')
      }
      emit('adapter/message', { ...message, authority, platform: bot.platform, botId: bot.id })
      let reparsed = false
      if (hasListeners('before-parse')) {
        const elements = message.elements ?? (message.content ? [h.text(message.content)] : [])
        const draft = {
          authority,
          platform: bot.platform,
          botId: bot.id,
          type: message.type,
          channelId: message.channelId,
          guildId: message.guildId,
          userId: message.userId,
          messageId: message.messageId,
          elements: structuredClone(elements),
        }
        await emitAsync('before-parse', draft)
        if (
          Array.isArray(draft.elements) &&
          draft.elements.every(isElement) &&
          !isDeepStrictEqual(elements, draft.elements)
        ) {
          const parsed = normalize(draft.elements)
          message = { ...message, elements: parsed, content: toText(parsed) }
          reparsed = true
        }
      }
      let quote
      if (allowed(bot)) {
        try {
          quote = await quotes.receive(bot, message)
        } catch (error) {
          log.warn('引用记录不可用', String(error))
        }
      }
      if (!allowed(bot) || !admitted() || !accepts(bot, message.type, message.channelId)) return recordStep(original, '接入范围或权限已变化')
      const actor = { type: message.type, channelId: message.channelId, userId: message.userId }
      const login = bot.selfId
      const session = inboundSession(
        bot, message, pipeline, quote, authority,
        (userId, level) => directory.authorize(scope, actor, userId, level),
        event,
        fromAdapter ? () => {
          return allowed(bot) && admitted() && bot.selfId === login && botRegistry.get(scope.botId, scope.platform) === bot &&
            hasOwner(bot) && accepts(bot, actor.type, actor.channelId) &&
            filter.accepts(bot, actor) &&
            directory.authority(scope, actor) === authority &&
            session.bot === bot && session.userId === actor.userId && session.channelId === actor.channelId &&
            session.type === actor.type && session.authority === authority && canSend?.(session) !== false
        } : undefined,
      )
      linkReceipt(original, session)
      if (!session.content.trim() && !session.elements.length) return recordStep(session, '解析后无有效内容')
      slots.set(session, slot)
      session.reparsed = reparsed
      const result = await captureTarget(session.target).run(() => personaScope.run(
        boundPersona(getConfig(), session.target, session.userId),
        async () => {
          if (hasListeners('message-created')) await emitAsync('message-created', session)
          if (hasListeners('message')) await emitAsync('message', session)
          if (!allowed(bot) || !admitted()) return recordStep(session, '接入范围或权限已变化')
          const cfg = getConfig()
          pipeline.config = {
            commandPrefixes: commandPrefixesOf(cfg),
            middlewareAfterCommand: !!cfg.middlewareAfterCommand,
          }
          if (pipeline.resolveSession(session, true)) slot?.finish()
          return pipeline.dispatch(session)
        },
      ))
      if (result?.error) {
        recordStep(original, '消息处理失败')
        log.error('处理消息出错', result.by, result.error)
      } else if (result?.by === 'command') recordStep(original, '已由聊天命令处理')
      else if (result?.by === 'middleware') recordStep(original, '已由中间件处理')
      else if (result && !result.handled) recordStep(original, '没有处理器接收此消息')
      return result
    } catch (error) {
      recordStep(original, '消息处理失败')
      log.error('处理消息出错', String(error))
      return { handled: false, by: null, error: String(error) }
    } finally {
      slot?.finish()
    }
  }

  const botRegistry = new BotRegistry()
  const adapterRegistry = new AdapterRegistry({
    bots: botRegistry,
    log: (message) => log.info(message),
    speak,
    onLogin(type, bot, login) {
      const event = { type, timestamp: Date.now(), login }
      emit(type, {
        bot,
        botId: bot.id,
        platform: bot.platform,
        selfId: bot.selfId,
        login,
        event,
        timestamp: event.timestamp,
      })
    },
    onSatori: (bot, event, context) => dispatchInbound(bot, inboundFromEvent(event, context), true, event),
    onEvent(platform, event, payload, bot) {
      try {
        if (!allowed(bot) || !hasOwner(bot)) return
        const notice = platformNotice(event, payload, bot)
        const raw = payload as { channelId?: string; type?: string; guildId?: string }
        const channel = notice?.channelId || raw?.channelId || notice?.guildId || raw?.guildId
        const kind = notice?.type || raw?.type
        if (!acceptsGroup({ ...raw, ...notice, bot, platform, botId: bot.id })) return
        if ((channel || kind === 'private' || kind === 'group' || kind === 'channel') && !accepts(bot, kind || 'channel', String(channel || ''))) return
        if (event === 'chat-notice') {
          const chat = payload as { action?: string; channelId: string; type: string; value: string }
          if (
            chat?.action === 'group-name' &&
            chat.type === 'group' &&
            filter.accepts(bot, {
              type: 'group',
              channelId: chat.channelId,
              userId: '',
            })
          ) {
            void directory
              .observeChannelName({ platform, botId: bot.id }, 'group', chat.channelId, chat.value)
              .catch((error) => log.warn('记录群名失败', String(error)))
          }
        }
        if (
          event === 'chat-notice' &&
          payload &&
          typeof payload === 'object' &&
          'action' in payload &&
          ('resourceEvent' in payload || payload.action === 'file')
        ) {
          const actor = payload as Record<string, unknown>
          if (
            !filter.accepts(bot, {
              type: actor.type === 'private' ? 'private' : 'group',
              channelId: String(actor.channelId ?? ''),
              userId: String(actor.userId ?? ''),
            })
          )
            return
        }
        const detail =
          event === 'message-deleted' && notice?.channelId && notice.messageId
            ? {
                type: notice.type,
                userId: notice.userId,
                operatorId: (notice.data.operator as { id?: string } | undefined)?.id,
                timestamp: notice.timestamp,
                channelId: notice.channelId,
                messageId: notice.messageId,
                raw: payload,
              }
            : payload
        if (event === 'message-deleted')
          void quotes
            .recall(bot, detail as MessageDeletion)
            .catch((error) => log.warn('记录撤回失败', String(error)))
        const enqueue = (work: () => Promise<unknown> | void) => {
          const row = detail as { type: string; channelId: string }
          const slot = reserve(bot, row.type, row.channelId)
          const self = bot.selfId
          void slot.previous.then(() => {
            if (allowed(bot) && bot.selfId === self && botRegistry.get(bot.id, bot.platform) === bot)
              return work()
          }).catch((error) => log.warn('聊天事件处理失败', String(error))).finally(slot.finish)
        }
        if (beforeEvent(event, detail, bot, enqueue) === false) return
        if (event === 'chat-notice') {
          const resource = (payload as { resourceEvent?: { name: string; data: unknown } })
            ?.resourceEvent
          if (resource && bot.supportsEvent?.(resource.name)) {
            emit(resource.name, platformNotice(resource.name, resource.data, bot, true))
          }
        }
        if (notice) emit(event, notice)
        emit('adapter/' + event, { platform, botId: bot.id, payload: detail })
      } catch (error) {
        log.warn('适配器事件 ' + event + ' 处理出错', String(error))
      }
    },
    wrapBot: (bot, spec, instanceId) => {
      const wrapped = wrapAdapterBot(bot, {
        transform: (nodes, current, event) =>
          renderComponents(
            pipeline,
            nodes,
            event ?? currentSendSession() ?? {
              type: 'send',
              bot: current,
              platform: current.platform,
              selfId: current.selfId,
            },
          ),
        inboundEvents: spec.events,
        instanceId:
          instanceId &&
          oneBotAccountId(instanceId, getConfig().modules[oneBotModule]?.legacyOneBotInstances),
        inRange: (type, id) => accepts(wrapped, type, id),
        events: sendEvents,
        canSend,
        error: (message) => log.error(message),
        allowed: () =>
          allowed(wrapped) && botRegistry.get(wrapped.id, wrapped.platform) === wrapped,
        log: (message) => log.info(message),
        speak,
      })
      return wrapped
    },
  })
  return {
    botRegistry,
    adapterRegistry,
    pipeline,
    dispatchInbound,
    recordSent: quotes.sent,
    recentSent: quotes.recentSent,
    closeQuoteHistory() {
      closed = true
      recentQQ.clear()
      quotes.close()
    },
  }
}
