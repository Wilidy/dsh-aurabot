import { acceptsInbound } from '../../../src/chat/inbound/filter/global-access.ts'
import { withRenderTarget } from '../../../src/core/module/context/execution.ts'
import { captureTarget } from '../../../src/core/bot/target-scope.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { chatPolicy, type ChatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { personaScope, safeId } from '../../../src/persona/personas.ts'
import { createHub, withChatSettings } from '../../modules/chat/index.ts'
import { adapterChatSettings, type AdapterChat } from '../../../src/core/config/adapter-chat.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import { roomOf, targetForAccount } from '../../../src/core/bot/room.ts'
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
  attention = undefined,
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
      const settings = adapterChatSettings(scoped, binding?.adapterChatFor?.(scope.platform, scope.botId))
      if (settings.stickers?.enabled && !use('stickers'))
        return { ...settings, stickers: { ...settings.stickers, enabled: false } }
      return settings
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
    beginDelivery: chatId => {
      const room = roomOf(chatId)
      if (room?.platform === 'sandbox') return use('adapter-sandbox')?.server?.beginDelivery?.(room.kind, room.id)
    },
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
      attention,
      groupInterest: (room, user, text) => use('memory')?.groupInterest?.(room, user, text),
      workMemory: () => use('memory'),
      workOutcome: (task) => use('mood')?.workOutcome?.(task),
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

export const BY_ROOM = new Set([
  'cleanOutbound',
  'inspectRecentImage',
  'recentMedia',
  'recentImages',
  'stickerElement',
  'taskHandoffs',
  'previewChatTools',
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
export const BY_SESSION = new Set([
  'trustedTurn',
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
export const BY_CHAT = new Set(['referenceImage', 'pushToSession', 'modelFor'])
export const ANY = [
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
export const BROADCAST = new Set([
  'recheckTasks',
  'remountAll',
  'refreshFriends',
  'setOutboundGuard',
  'setOutboundEngineResolver',
])
