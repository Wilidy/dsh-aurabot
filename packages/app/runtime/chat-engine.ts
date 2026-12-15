import { personaScope } from '../../../src/persona/personas.ts'
import { createHub, withChatSettings } from '../../modules/chat/index.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import { roomKey, roomOf, targetForAccount } from '../../../src/core/bot/room.ts'
import { toText, type Element } from '../../../src/core/message/element/element.ts'

export function createChatHub({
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
  const hub = createHub({
    scope,
    localApi: local,
    dsh: ctx,
    getConfig,
    log: logger.child('chat'),
    bot,
    resolveBot,
    stickers,
    tts,
    asr: () => modules()?.services?.get?.('asr') ?? null,
    services: (name) => modules()?.services?.get?.(name) ?? null,
    askModel: generate,
    buildTools: (where, options) => modules().chatTools(where, false, options),
    capabilitiesOf: (id) =>
      typeof modules().capabilitiesOf === 'function' ? modules().capabilitiesOf(id) : [],
    contextProviders: [(args) => modules().contextFor(args)],
    onActivity: (a) => modules().emit('activity', a),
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
      quoteSource: (request) => modules()?.bail('chat/quote-source', request),
      reply: (text, info) => modules().filter('reply', text, info),
      secrets: () => [],
      deniedTools: () => deniedTools(),
      groupDecide: (decision, info) => modules().filter('group/decide', decision, info),
      prompt: (content, info) => modules().filter('prompt', content, info),
      clearTurnReminders: (chatId: string) => modules()?.clearTurnReminders?.(chatId),
      takeTurnReminders: (chatId: string) => modules()?.takeTurnReminders?.(chatId) ?? [],
      items: (items, info) => modules().filter('reply/items', items, info),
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
        const event = {
          bot: account,
          platform: account.platform,
          botId: account.id,
          type: target.type,
          channelId: target.type === 'private' ? undefined : target.id,
          userId: target.type === 'private' ? target.id : undefined,
          target: { ...target },
          elements,
        }
        if (await modules().claim('before-send', event)) return { cancelled: true, text: '' }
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
        const choice =
          target && self && modules().services.get('llm')?.config?.model.get(target, self)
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
  'lastTextOf',
  'prevTextOf',
  'speakersOf',
  'subagentFor',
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
  'filterHistory',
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
  'remountAll',
  'refreshFriends',
  'setOutboundGuard',
  'setOutboundEngineResolver',
])

export function createChatEngines({ registry, create, log, ownerChat = () => '', active = () => true }) {
  const hubs = new Map<string, any>()
  const keyOf = (platform: string, id: string) => platform + '/' + id
  function hubFor(bot: BotLike | undefined) {
    if (!bot || !active()) return undefined
    const key = keyOf(bot.platform, bot.id)
    let hub = hubs.get(key)
    if (!hub) {
      hub = create(() => registry.get(bot.id, bot.platform), {
        platform: bot.platform,
        botId: bot.id,
      })
      hubs.set(key, hub)
      log.info(`对话引擎接入 ${key}`)
    }
    return hub
  }
  const all = () => [...hubs.values()]
  function ofRoom(chatId) {
    const room = roomOf(chatId)
    if (!room) return undefined
    return (
      hubs.get(keyOf(room.platform, room.botId)) ?? hubFor(registry.get(room.botId, room.platform))
    )
  }
  function ofSession(sessionId) {
    for (const bot of registry.list()) {
      const hub = hubFor(bot)
      if (hub?.chatOfSession(sessionId)) return hub
    }
  }
  const ofChat = (chat) => ofRoom(typeof chat === 'string' ? chat : chat?.chatId)
  const any = () => all().find((hub) => hub) ?? hubFor(registry.list()[0])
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
        if (name === 'runRoomSystemTurn' || name === 'roomSystemCooldown')
          return (room, ...args) => {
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
            const hub = account
              ? ofRoom(roomKey({ ...account, type: 'private', id: String(id) }))
              : ofRoom(ownerChat()) || any()
            return hub?.resetPersonChat(id) ?? { ok: false, message: '没有可用的聊天引擎' }
          }
        if (name === 'resetSessions')
          return (account) => {
            const hub =
              hubs.get(keyOf(account.platform, account.botId)) ??
              hubFor(registry.get(account.botId, account.platform))
            return hub?.resetSessions(account) ?? { ok: false, message: '没有可用的聊天引擎' }
          }
        if (name === 'onMessage')
          return (session, deleted) => hubFor(session.bot)?.onMessage(session, deleted)
        if (name === 'onNotice') return (bot, notice) => hubFor(bot)?.onNotice(notice)
        if (name === 'readChatLog' || name === 'chatLogOf' || name === 'chatLogDays')
          return (...args) => any()?.[name](...args) ?? []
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
          return () => Object.assign({}, ...all().map((hub) => hub.sessions()))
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
            for (const hub of all()) {
              const r = await hub.flushOutbox(...args)
              total.sent += r?.sent || 0
              total.dropped += r?.dropped || 0
              total.left += r?.left || 0
            }
            return total
          }
        if (name === 'dispose')
          return () => {
            for (const hub of all()) hub.dispose()
            hubs.clear()
          }
        if (name === 'lastOwnerChatAt')
          return Math.max(0, ...all().map((hub) => hub.lastOwnerChatAt || 0))
        if (name === 'lastBotToOwner')
          return (
            all()
              .map((hub) => hub.lastBotToOwner)
              .filter(Boolean)
              .sort((a, b) => b.at - a.at)[0] ?? { at: 0, text: '' }
          )
        if (name === 'lastPrivateAt')
          return (userId) => Math.max(0, ...all().map((hub) => hub.lastPrivateAt(userId)))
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
  const timeline = {
    enabled: () => true,
    read(target, selfId, _persona) {
      const room = roomKey(target)
      const hub = ofRoom(room)
      if (!hub) return { room, busy: false, revision: 0, messages: [] }
      const rows = [1, 0]
        .flatMap((n) => hub.chatLogOf(day(n)))
        .filter(
          (row) =>
            row.chatId === room &&
            row.text &&
            !row.forgottenAt &&
            (!row.selfId || row.selfId === selfId),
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
        ofRoom(room)?.logChat(
          room,
          line.role === 'assistant' ? 'bot' : line.speaker,
          line.text,
          line.role === 'assistant' ? selfId : '',
          { at: line.at },
        )
      return Boolean(await (persona ? personaScope.run(persona, write) : write()))
    },
  }
  return { router, hubFor, ofRoom, timeline, list: () => all() }
}
