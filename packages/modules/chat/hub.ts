import { selfName } from '../../../src/persona/personas.ts'
import { createGroupScenes } from '../../../src/chat/policy/rules/group-scene.ts'
import { chatSettingsScope } from './context/settings.ts'
import { roomSettings } from '../../../src/chat/policy/room-settings.ts'
import { faceService } from '../../../src/core/message/media/sticker.ts'
import { isOwnerRoom, ownerId } from '../../../src/core/config/owners.ts'
import { createMessageMedia } from './media/context.ts'
import { createTimeline } from './store/timeline.ts'
import { createSessionReset } from './session/reset.ts'
import { createDirectTurns } from './turn/direct.ts'
import { createBackgroundTurns } from './turn/background.ts'
import { createTurnSubmission } from './turn/submit.ts'
import { createTurnQueue } from './turn/queue.ts'
import { createIncomingMessages } from './events/message.ts'
import { createSessionBindings } from './session/bindings.ts'
import { createTurnEvents } from './turn/events.ts'
import { createSessionManager } from './session/manager.ts'

import { createDeliverySources } from './delivery/sources.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { isSharedRoom, targetForAccount } from '../../../src/core/bot/room.ts'
import { describeReplyDifferences } from '../../../src/chat/reply/format/platform.ts'
import {
  parseReply,
  bubbleDelay,
  itemsToLine,
  cleanOutboundText,
  cleanOutboundSegments,
  tidyPunctuation,
  hasSuspectTagShape,
} from '../../../src/chat/reply/index.ts'
import {
  checkAllowed,
  groupResponseMode,
  isOwner,
} from '../../../src/chat/policy/rules/access.ts'
import { guardOutgoing } from '../../../src/chat/inbound/hooks/guard.ts'
import { currentPromptSources } from '../../../src/security/leak-guard.ts'
import { noticeText } from '../../../src/chat/reply/notices/index.ts'

export * from './context/context.ts'

import { createSessionStore } from './store/sessions.ts'
import { createOutbound } from './delivery/outbound.ts'
import { createDeliver } from './delivery/deliver.ts'
import { createTurnState } from './turn/turn-state.ts'
import { createStats } from './store/stats.ts'
import { createMediaScope, type AccountMedia } from './media/account.ts'
import { createOutbox } from './delivery/outbox.ts'
import { createGroupEvents } from './events/group.ts'
import { createNoticeHandler } from './events/notices.ts'
import { createSubagent } from './subagent/index.ts'
import { createOutboundGuard } from './delivery/guard.ts'
import { createDirectory } from './directory.ts'
import { createReact } from './media/react.ts'
import { createSessionQuery } from './session/query.ts'
import { createTyping } from './media/typing.ts'
import { createCapture } from './turn/capture.ts'
import { captureStore, sessionKey, simulationStore } from './context/context.ts'

export function createHub({
  scope,
  dsh,
  getConfig: sharedConfig,
  log,
  bot: botOf,
  resolveBot,
  stickers,
  outbox: injectedOutbox,
  tts,
  asr,
  buildTools,
  contextProviders,
  onActivity,
  memoryScore,
  chatPace,
  clearMute,
  isMuted,
  dislikes,
  personMeta,
  random = Math.random,
  moodEffects,
  localApi,
  hooks,
  availableModels,
  toolsGeneration,
  capabilitiesOf,
  askModel,
  services,
}: Record<string, any>) {
  const getConfig = () => roomSettings(sharedConfig(), chatSettingsScope.getStore())
  const mood = () =>
    (typeof moodEffects === 'function' ? moodEffects() : null) || {
      sticker: 1,
      voice: 1,
      delay: 1,
      chatty: 1,
    }
  const store = createSessionStore({ getConfig, scope })
  const { pnow, map, sessionPersona, memoryResetAt, filterHistory } = store

  const sessionToChat = new Map()
  const turnState = new Map()

  const systemStarting = new Set()
  const systemFailures = new Map()
  const groups = {
    groupBuf: new Map(),
    groupInterjects: new Map(),
    groupSaid: new Map(),
    groupMusts: new Map(),
    groupRefs: new Map(),
    groupEngaged: new Map(),
    groupEngagedRun: new Map(),
    scenes: createGroupScenes(),
    groupNames: new Map(),
  }
  const { groupBuf, groupSaid, groupRefs, groupEngaged, scenes, groupNames } = groups
  const ENGAGE_MS = 3 * 60_000
  const { refreshFriends, isFriend, membersOf, userName } = createDirectory(botOf, log)

  const scopeDir = ['bots', `${scope.platform}-${scope.botId}`.replace(/[^\w.-]/g, '_')]
  const localMedia = createMediaScope(
    () => (botOf()?.status === 'online' ? String(botOf().selfId || '') || null : null),
    log,
    [...scopeDir, 'media'],
  )
  let previousMedia: AccountMedia | undefined
  function clearGroupMedia() {
    for (const cache of Object.values(groups)) cache.clear()
    sentIds.clear()
  }
  function currentMedia(): AccountMedia | undefined {
    const next = disposed ? undefined : localMedia.current()
    if (next && next !== previousMedia) {
      next.signal.addEventListener('abort', clearGroupMedia, { once: true })
    }
    previousMedia = next
    return next
  }
  const pauses = new Set<() => void>()
  const sendChain = new Map()

  function chainSend(chatId, run, label) {
    const start = () => {
      try {
        return Promise.resolve(run())
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const prev = sendChain.get(chatId)

    const next = (prev ? prev.then(start, start) : start()).catch((error) =>
      log.warn(label, error.message),
    )
    sendChain.set(chatId, next)
    const done = () => {
      if (sendChain.get(chatId) === next) sendChain.delete(chatId)
    }
    next.then(done, done)
    return next
  }
  const faceTable = () => {
    const account = botOf()
    return account ? services?.(faceService(account.platform, account.id)) : null
  }
  const faces = { idOf: (name) => faceTable()?.idOf(name), nameOf: (id) => faceTable()?.nameOf(id) }
  const { maybeReact } = createReact({ getConfig, log, botOf, faces, mood })
  const noticesFor = new Map()
  const saidElsewhere = new Map()
  const proactiveLogAt = new Map()
  const { outputSources, outputScope, sourcesFor, cleaningFor } = createDeliverySources(
    (chatId) => isOwnerRoom(getConfig(), chatId),
    (chatId) => hooks?.secrets?.({ chatId }) ?? [],
    (message) => log.warn(message),
    (chatId) => {
      const bot = botOf()
      return bot?.status === 'online' && targetForAccount(chatId, bot)
        ? bot.replyElements
        : undefined
    },
  )

  const deliveryLifetime = new AbortController()
  let disposed = false
  const isDisposed = () => disposed
  const disposedError = () =>
    Object.assign(new Error('Aurabot 插件已卸载'), { code: 'AURABOT_DISPOSED' })
  const assertActive = () => {
    if (disposed) throw disposedError()
  }

  const turnGuard = createTurnState({ getConfig, log, map, assertActive })
  const { busy, running, groupChatAllowed, checkTurn, isBusy } = turnGuard

  const { setOutboundGuard, wantsOutbound, passOutbound, settleOutbound } = createOutboundGuard({
    log,
  })

  function pause(ms) {
    if (disposed) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        pauses.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      pauses.add(done)
    })
  }

  let arrivalSequence = 0
  const arrivals = new Map<string, number>()
  function noteArrival(room: string) {
    arrivals.delete(room)
    arrivals.set(room, ++arrivalSequence)
    if (arrivals.size > 4096) arrivals.delete(arrivals.keys().next().value)
  }

  const sentIds = new Set()
  const outbox =
    injectedOutbox ??
    createOutbox({ file: dataDir(...scopeDir, 'outbox.json'), log: log.child?.('outbox') ?? log })
  const stats = createStats({ file: dataDir(...scopeDir, 'stats.json'), log })
  const { conversationArchive, activity, chatLog, forgetChatLog, noteTurnActivity, closeLogs } =
    createTimeline({
      database: () => services?.('database'),
      scope,
      logIdentity: (includeName = false) => ({
        selfId: botOf()?.selfId,
        personaId: pnow(),
        ...(includeName && { personaName: selfName(getConfig()) }),
      }),
      getConfig,
      log,
      store,
      hooks,
      saidElsewhere,
      proactiveLogAt,
      cleaningFor,
    })
  const {
    logChat,
    noteSaid,
    noteProactive,
    chatLogDays,
    deleteChatLog,
    chatLogOf,
    proactiveFromChatLog,
  } = chatLog
  const notices = createNoticeHandler({
    getConfig,
    bot: botOf,
    allowed: (ev) => {
      const account = botOf()
      const owner = isOwner(getConfig(), ev.userId, {
        platform: account?.platform,
        botId: account?.id,
      })
      return (
        owner ||
        checkAllowed(getConfig(), {
          kind: ev.type,
          userId: String(ev.userId),
          groupId: ev.type === 'group' ? String(ev.channelId) : '',
          platform: account?.platform,
          botId: account?.id,
        }).allowed
      )
    },
    userName,
    log,
    isDisposed,
    sentIds,
    faces,
    noticeText,
    logChat,
    noticesFor,
  })

  const lastSpeaker = new Map()

  const outbound = createOutbound({
    signal: deliveryLifetime.signal,
    getConfig,
    log,
    bot: botOf,
    outbox,
    stickers,
    tts,
    hooks,
    isDisposed,
    bump: stats.bump,
    pnow,
    sentIds,
    outputScope,
    outputSources,
    currentPromptSources,
    groupChatAllowed,
    cleaningFor,
    membersOf,
    wantsOutbound,
    passOutbound,
    settleOutbound,
    noteProactive,
    pause,
  })
  const {
    targetOf,
    sendSegments,
    sendText,
    sendVoice,
    sendVoiceFile,
    sendFile,
    sendSticker,
    localImageBlocked,
    sendImage,
    silenceTurn,
    sendReplyElements,
    checkSendableFile,
    flushOutbox,
  } = outbound

  const turnContext = (where) => {
    const chat = where?.chat
    const account = botOf()
    const target = targetForAccount(chat?.chatId, account)
    function sourceMessage(id: string) {
      const state = turnState.get(sessionKey(where.sessionId))
      const token = state?.turnToken
      if (
        !target ||
        !token ||
        token.superseded ||
        state.system ||
        state.directOwner ||
        turnGuard.busyTurns.get(chat.chatId) !== token
      )
        return undefined
      const source = token.sourceMessages?.get(id)
      if (!source) return undefined
      const current = services?.('session-authority')?.read(
        { platform: target.platform, botId: target.botId },
        { type: target.type, channelId: target.id, userId: source.userId },
      )
      return { ...source, authority: Math.min(source.authority, current ?? source.authority) }
    }
    return {
      ...where,
      target,
      selfId: target ? account?.selfId : undefined,
      actors: () => turnSenders(where.sessionId),
      sourceMessage,
      session: {
        bot: account && { id: account.id, platform: account.platform, selfId: account.selfId },
        get userId() {
          const senders = turnSenders(where.sessionId)
          return senders.length === 1 ? senders[0] : undefined
        },
        get messageId() {
          return turnState.get(sessionKey(where.sessionId))?.messageId || ''
        },
        sourceMessage,
        get platformTurn() {
          const state = turnState.get(sessionKey(where.sessionId))
          return Boolean(state?.turnToken && !state.directOwner && !state.system)
        },
        get participantRanks() {
          const state = turnState.get(sessionKey(where.sessionId))
          const senders = [
            ...new Set([...turnSenders(where.sessionId), ...(state?.authoritySenders || [])]),
          ]
          if (!target || !senders.length) return []
          const directory = services?.('session-authority')
          return senders.map(
            (userId) =>
              directory?.read(
                { platform: target.platform, botId: target.botId },
                { type: target.type, channelId: target.id, userId },
              ) ?? 0,
          )
        },
        get authority() {
          const ranks = this.participantRanks
          return ranks.length ? Math.min(...ranks) : 0
        },
      },
    }
  }
  const turnHooks = hooks?.prompt
    ? { ...hooks, prompt: (content, info) => hooks.prompt(content, turnContext(info)) }
    : hooks
  const bindings = createSessionBindings({
    authorityFor: (sessionId, chat) => turnContext({sessionId, chat}).session.authority,
    log,
    getConfig,
    random,
    outbound,
    cleaningFor,
    assertActive,
    buildTools: typeof buildTools === 'function'
      ? (where) => {
          const key = sessionKey(where.sessionId)
          const turn = turnState.get(key)?.toolRound
          return buildTools(turnContext(where), turn ? {
            turn,
            current: () => !isDisposed() && turnState.get(key)?.toolRound === turn &&
              !turnState.get(key)?.turnToken?.superseded,
            refresh: () => refreshChatTools(key),
          } : undefined)
        }
      : buildTools,
    hooks: turnHooks,
    botSelfId: () => botOf()?.selfId,
    replyDifferencesFor(chatId) {
      const bot = botOf()
      const target = targetForAccount(chatId, bot)
      return target ? describeReplyDifferences(bot, target.type) : ''
    },
    toolsGeneration,
    turnState,
    turnGuard,
    isDisposed,
    contextProviders: (contextProviders || []).map(
      (provider) => (where) => provider(turnContext(where)),
    ),
    sourcesFor,
    outputSources,
    outputScope,
  })
  const {
    mount,
    remountAll,
    mounted,
    applyGroupGate,
    clearSlowNotices,
    slowNoticeSent,
    dispose: disposeMounts,
  } = bindings
  let resettingSessions = false
  let resolvingSessions = 0
  const manager = createSessionManager({
    scope,
    resolveBot: (id, platform) => {
      if (id && platform && resolveBot) return resolveBot(id, platform)
      const account = botOf?.()
      return (!id || id === account?.id) && (!platform || platform === account?.platform)
        ? account
        : undefined
    },
    dsh,
    getConfig,
    log,
    store,
    groupNames,
    systemFailures,
    sessionToChat,
    checkTurn,
    assertActive,
    isDisposed,
    availableModels,
    hooks,
    mount,
  })
  const sessions = { ...manager, agentFor }
  const {
    ensureWorkspace,
    chatCooldown,
    systemSessionCooldown,
    targetModel,
    health: sessionHealth,
    isCreating,
    dispose: disposeSessions,
  } = sessions

  const deliverMod = createDeliver({
    botOf,
    authorityOf: (scope,message) => services?.('session-authority')?.read(scope,message),
    getConfig,
    log,
    hooks,
    stickers,
    outbox: injectedOutbox,
    groupRefs,
    groupSaid,
    scenes,
    saidElsewhere,
    askModel,
    outputScope,
    outputSources,
    currentPromptSources,
    groupChatAllowed,
    cleaningFor,
    random,
    mood,
    silenceTurn,
    guardOutgoing,
    parseReply,
    hasSuspectTagShape,
    tidyPunctuation,
    cleanOutboundSegments,
    itemsToLine,
    bubbleDelay,
    pause,
    sendText,
    sendVoice,
    sendSticker,
    localImageBlocked,
    sendImage,
    sendFile,
    sendReplyElements,
    logChat,
    onActivity,
    noteTurnActivity,
    isDisposed,
  })
  const { deliver, setOutboundEngineResolver } = deliverMod

  const media = createMessageMedia({
    quoteSource: hooks?.quoteSource,
    currentMedia,
    getConfig,
    log,
    bot: botOf,
    store,
    groups,
    faces,
    activity,
    sentIds,
    assertActive,
    asr,
    personMeta,
  })
  const {
    recentMediaOf,
    groupName,
    referenceImage,
    repliedToBot,
    transcribe,
    localTranscribe,
    groupPrompt,
  } = media
  const { onGroupFile, onPoke, onRecall } = createGroupEvents({
    isDisposed,
    getConfig,
    getSelfId: () => activity.selfId,
    bot: botOf,
    userName,
    hooks,
    recordNotice: notices.onNotice,
    authority: (event) => {
      const bot = botOf()
      return bot
        ? (services?.('session-authority')?.read(
            { platform: bot.platform, botId: bot.id },
            event,
          ) ?? 0)
        : 0
    },
    groupResponseMode,
    onMessage: (event) => onMessage(event),
    log,
  })
  const { enqueue, release } = createTurnQueue({
    getConfig,
    log,
    isDisposed,
    turnGuard,
    groups,
    stats,
    groupPrompt,
    lastSpeaker,
    pushToSession: (chat, content, senderId, options) =>
      pushToSession(chat, content, senderId, options),
    cancelActiveTurn: (chatId: string) => {
      const key = turnGuard.busySessions.get(chatId) || turnGuard.running.get(chatId)
      const rec = key ? mounted.get(key) : null
      if (rec?.agent && typeof rec.agent.cancel === 'function') {
        void Promise.resolve(rec.agent.cancel({ kind: 'user' })).catch(() => {})
      }
    },
  })

  const typing = createTyping({ isDisposed, getConfig, bot: botOf })
  const { startTyping, stopTyping } = typing

  const {
    chatOfSession,
    findSession,
    turnHasOwner,
    turnSenders,
    turnSendersAllOwner,
    turnDirectFromOwner,
    personaOf,
    hubBusy,
    isOwnedSession,
  } = createSessionQuery({
    bot: botOf,
    sessionAccounts: store.sessionAccounts,
    getConfig,
    isOwner: (cfg, userId, where) => {
      const target = targetForAccount(where?.chatId, botOf())
      const authority = services?.('session-authority')
      if (!authority) return isOwner(cfg, userId, where)
      return Boolean(
        target &&
          authority.read(
            { platform: target.platform, botId: target.botId },
            { type: target.type, channelId: target.id, userId },
          ) === 5,
      )
    },
    sessionKey,
    turnState,
    sessionToChat,
    sessionPersona,
    mounted,
    busy,
    isBusy,
    running,
    systemStarting,
    map,
    scope,
  })

  const { capture, simulateTurn } = createCapture({
    captureStore,
    simulationStore,
    turnState,
    sessionKey,
  })

  function refreshTools(key: string) {
    const rec = mounted.get(key)
    if (rec) mount(rec.agent, rec.chat, rec.level)
  }
  function refreshChatTools(key: string) {
    refreshTools(key)
    if (mounted.get(key)?.chat.kind === 'group') applyGroupGate(key, turnSendersAllOwner(key))
  }
  const { pushToSession, clearSeed } = createTurnSubmission({
    prepareImages: async (content) => {
      const account = currentMedia()
      if (!account) return
      const settings = getConfig().stickers
      const review = await account.imageNotes.prepare(content, stickers?.library?.(), {
        mode: settings?.receiveMode,
        labels: stickers?.labels?.(),
        recognize: settings?.enabled && settings.caption ? stickers?.recognize : undefined,
        signal: account.signal,
      })
      if (account !== currentMedia()) throw Error('图片识别期间机器人账号已切换')
      return review
    },
    getConfig,
    log,
    dsh,
    bot: botOf,
    activity,
    targetOf,
    assertActive,
    store,
    turnGuard,
    agentFor,
    turnState,
    memory: {
      sourcesFor,
      conversationArchive,
      noticesFor,
      saidElsewhere,
      proactiveFromChatLog,
      deliveryCorrection: chatLog.deliveryCorrection,
      proactiveLogAt,
      outputSources,
    },
    hooks: turnHooks,
    release,
    startTyping,
    refreshTools,
    applyGroupGate,
    turnSendersAllOwner,
    turnPreamble: bindings.turnPreamble,
  })
  async function agentFor(...args: Parameters<typeof manager.agentFor>) {
    if (resettingSessions) throw new Error('该机器人正在归档会话，请稍后再试')
    resolvingSessions++
    try {
      return await manager.agentFor(...args)
    } finally {
      resolvingSessions--
    }
  }

  async function resetSessions(account) {
    if (resettingSessions || resolvingSessions || hubBusy()) {
      return { ok: false, message: '该机器人正在处理会话，请稍后重试' }
    }
    resettingSessions = true
    try {
      return await archiveSessions(account)
    } finally {
      resettingSessions = false
    }
  }

  const {
    resetChat,
    resetPersonChat,
    resetSessions: archiveSessions,
  } = createSessionReset({
    scope,
    dsh,
    log,
    store,
    chatLog,
    sessionToChat,
    turnState,
    bindings,
    clearSeed,
    stopTyping,
    outputSources,
    turnGuard,
    sendChain,
    isCreating,
    noticesFor,
    saidElsewhere,
    currentMedia,
    scenes,
    groupBuf,
  })
  const contactName = (chatId: string, id: string) => {
    const target = targetForAccount(chatId, botOf())
    if (!target) return id
    return services?.('session-authority')?.displayName?.({
      platform: target.platform,
      botId: target.botId,
      kind: 'user',
      id,
    }) || id
  }
  const background = createBackgroundTurns({
    contactName,
    dsh,
    log,
    getConfig,
    store,
    sessionToChat,
    turnState,
    bindings,
    sessions,
    systemFailures,
    systemStarting,
    assertActive,
    isDisposed,
    sourcesFor,
  })
  const directTurns = createDirectTurns({
    contactName,
    getConfig,
    log,
    assertActive,
    turnGuard,
    outbound,
    sessions,
    store,
    release,
    pushToSession,
    isMuted,
    transcribe,
    logChat,
    activity,
    onActivity,
  })
  const { onSessionEvent } = createTurnEvents({
    refreshQueuedTools: refreshChatTools,
    isDisposed,
    selfId: () => activity.selfId,
    sessionToChat,
    store,
    findSession,
    turnState,
    getConfig,
    log,
    chainSend,
    deliver,
    slowNoticeSent,
    clearSlowNotices,
    turnGuard,
    stopTyping,
    mounted,
    release,
    conversationArchive,
    sendChain,
    hooks,
  })

  const { onMessage } = createIncomingMessages({
    getConfig,
    log,
    isDisposed,
    store,
    activity,
    groups,
    turnGuard,
    policy: {
      currentLevel: (bot, id) => services?.('identity-directory')?.level?.({ platform: bot.platform, botId: bot.id, kind: 'user', id }),
      isBot: (bot, id) => services?.('session-authority')?.isBot?.({ platform: bot.platform, botId: bot.id }, id),
      chatPace,
      clearMute,
      isMuted,
      dislikes,
      personMeta,
      random,
      onActivity,
      hooks,
      maybeReact,
      mood,
      memoryScore,
      askModel,
    },
    media: { ...media, faces, stickers, currentMedia },
    conversation: {
      stats,
      logChat,
      noteArrival,
      refreshFriends,
      repliedToBot,
      sendSegments,
      outbox,
    },
    enqueue,
  })

  const subagent = createSubagent({
    systemChatId: sessions.systemChatId,
    dsh,
    getConfig,
    agentFor,
    assertActive,
    capabilitiesOf,
    log,
    getLastOwnerChatAt: () => activity.lastOwnerChatAt,
  })
  const { subagentFor, runSubagentTurn } = subagent

  function dispose() {
    if (disposed) return
    disposed = true
    deliveryLifetime.abort(disposedError())

    stats.save(true)

    const activeKeys = new Set([...turnGuard.busySessions.values(), ...turnGuard.running.values()])
    for (const [key, turn] of turnState) if (turn.system) activeKeys.add(key)
    for (const key of activeKeys) {
      const agent = mounted.get(key)?.agent
      try {
        if (agent?.cancel) void Promise.resolve(agent.cancel({ kind: 'user' })).catch(() => {})
      } catch (error) {
        log.warn('取消会话失败', error.message)
      }
    }
    turnGuard.dispose()
    typing.stopAll()
    for (const done of [...pauses]) done()
    background.dispose(disposedError())
    directTurns.dispose()
    disposeMounts()
    sessionToChat.clear()
    turnState.clear()
    outputSources.clear()
    disposeSessions()
    previousMedia?.signal.removeEventListener('abort', clearGroupMedia)
    localMedia.dispose()
    clearGroupMedia()
    previousMedia = undefined

    closeLogs()
  }

  return {
    bot: botOf,
    scope,
    dispose,

    cleanOutbound: (chatId, text) => cleanOutboundText(String(text ?? ''), cleaningFor(chatId)),

    remountAll,
    ensureDebugSession: background.ensureDebugSession,
    debugSay: background.debugSay,
    modelFor: targetModel,

    async inspectRecentImage(chatId: string, userId: string) {
      const account = currentMedia()
      const row = recentMediaOf(chatId, userId).at(-1)
      if (
        !account ||
        !row ||
        !row.messageId ||
        !row.imageIndex ||
        !/^-?[1-9]\d*$/.test(row.messageId)
      )
        return
      const raw = await referenceImage({ chatId }, 'msg:' + row.messageId + ':' + row.imageIndex)
      if (currentMedia() !== account) return
      return { ...account.imageNotes.inspect(raw, stickers?.library?.(), stickers?.labels?.()), raw, messageId: row.messageId }
    },
    recentMedia: recentMediaOf,
    recentImages: (id: string) => recentMediaOf(id),
    stickerElement: (id: string, index: number) => currentMedia()?.stickers.of(id, index),
    referenceImage,
    recentFiles: (chatId) => currentMedia()?.files.get(chatId) || [],
    stickerOf: (chatId, index) => currentMedia()?.stickers.of(chatId, index) ?? null,
    capture,
    simulateTurn,
    onMessage,
    onSessionEvent,

    maybeReact,
    deliver,
    sendText,

    setOutboundGuard,

    setOutboundEngineResolver,
    sendVoice,
    sendVoiceFile,
    sendFile,
    sendSticker,
    sendImage,
    checkSendableFile,
    sendSegments,
    flushOutbox,

    noteProactive,
    pushToSession,
    runTurnInChat: directTurns.runTurnInChat,
    receiveOwnerMessage: directTurns.receiveOwnerMessage,
    runSystemTurn: background.runSystemTurn,
    systemSessionCooldown,
    chatCooldown,
    sessionHealth,
    runSubagentTurn,
    subagentFor,
    turnAuthority: (sessionId) =>
      turnContext({sessionId, chat: {chatId: chatOfSession(sessionId)}}).session.authority,
    turnSendersAllOwner,
    turnDirectFromOwner,

    turnRunning: (chatId) =>
      running.has(String(chatId || '')) ||
      turnGuard.pending.has(String(chatId || '')) ||
      turnGuard.busyTurns.has(String(chatId || '')),

    markSlowNotice: (sessionId) => {
      if (sessionId) slowNoticeSent.add(sessionKey(sessionId))
    },
    onNotice: (ev) =>
      ev.action === 'recall'
        ? onRecall(ev)
        : ev.action === 'poke'
          ? onPoke(ev)
          : ev.action === 'file'
            ? onGroupFile(ev)
            : notices.onNotice(ev),
    turnHasOwner,
    turnSenders,
    resetChat,
    resetPersonChat,
    memoryResetAt,
    filterHistory,
    recallQuote(chatId: string, messageId: string) {
      media.quotes.recall(chatId, messageId)
      if (isSharedRoom(chatId)) {
        for (const row of groupBuf.get(chatId) || [])
          if (row.replyId === messageId) row.quote = null
      }
    },
    joinTopic: (room) => {
      if (isSharedRoom(room)) groupEngaged.set(room, Date.now() + ENGAGE_MS)
    },
    leaveTopic: (room) => {
      if (isSharedRoom(room)) {
        groupEngaged.delete(room)
        scenes.forgetRoom(room)
      }
    },
    chatOfSession,
    personaOf,
    busy: hubBusy,
    isOwnedSession,
    resetSessions,
    lastTextOf: (sessionId) => turnState.get(sessionKey(sessionId))?.lastText || '',
    prevTextOf: (sessionId) => turnState.get(sessionKey(sessionId))?.prevText || '',
    recentMessagesOf: (chatId, limit = 32) =>
      getConfig().conversationContext?.enabled === true
        ? conversationArchive().recent(chatId, limit)
        : [],
    speakersOf: (sessionId) => turnState.get(sessionKey(sessionId))?.speakers || [],
    logChat,
    roomArrival: (room: string) => arrivals.get(room) || 0,
    chatLogRevision: () => chatLog.revision(),
    refreshFriends,
    isFriend: (id) => isFriend(String(id)),
    localTranscribe,
    ensureWorkspace,
    chatLogOf,
    readChatLog: chatLog.readChatLog,
    ensureChatLog: chatLog.ensureChatLog,
    forgetChatLog,
    noteSaid,
    chatLogDays,
    deleteChatLog,
    sessions: () => map().chats,
    groupName,
    stats: () => ({ ...stats.value }),
    get lastChatAt() {
      return activity.lastChatAt
    },
    get lastOwnerChatAt() {
      return activity.lastOwnerChatAt
    },
    lastPrivateAt: (qq) => activity.lastPrivateAt.get(String(qq)) || 0,

    saidElsewhereOf: (chatId) => (saidElsewhere.get(String(chatId)) || []).map((x) => x.text),

    proactiveHistoryOf: (chatId) => proactiveFromChatLog(String(chatId)).map((x) => x.text),
    get lastBotToOwner() {
      return activity.lastBotToOwner
    },
    get selfId() {
      return activity.selfId
    },
    groupNames,
  }
}
