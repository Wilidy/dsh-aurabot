import { createHubOutbound } from './hub-outbound.ts'
import { createSessionTools } from './hub-tools.ts'
import { createHubDelivery } from './hub-delivery.ts'
import { createHubDispatch } from './hub-dispatch.ts'
import { createHubEvents } from './hub-events.ts'
import { createHubApi } from './hub-api.ts'
import { createGroupScenes } from '../../../src/chat/policy/rules/group-scene.ts'
import { chatSettingsScope } from './context/settings.ts'
import { roomSettings } from '../../../src/chat/policy/room-settings.ts'
import { faceService } from '../../../src/core/message/media/sticker.ts'
import { isOwnerRoom } from '../../../src/core/config/owners.ts'
import { createSessionReset } from './session/reset.ts'
import { createSessionManager } from './session/manager.ts'
import { createDeliverySources } from './delivery/sources.ts'
import { targetForAccount } from '../../../src/core/bot/room.ts'
import { createSessionStore } from './store/sessions.ts'
import { createTurnState } from './turn/turn-state.ts'
import { createMediaScope, type AccountMedia } from './media/account.ts'
import { createOutboundGuard } from './delivery/guard.ts'
import { createDirectory } from './directory.ts'
import { createReact } from './media/react.ts'

export * from './context/context.ts'

export function createHub({
  scope,
  instance = '',
  instanceUuid = '',
  taskContext,
  acceptHistory,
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
  promptBlocks = (_kind: string): any[] => [],
  onActivity,
  onThinking,
  beginDelivery,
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
  const store = createSessionStore({ getConfig, scope, instance, instanceUuid, acceptHistory })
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

  const prefix = instance ? ['modules-data', 'chat', 'instances', instance] : []
  const scopeDir = [...prefix, 'bots', `${scope.platform}-${scope.botId}`.replace(/[^\w.-]/g, '_')]
  const localMedia = createMediaScope(
    () => (botOf()?.status === 'online' ? String(botOf().selfId || '') || null : null),
    log,
    [...scopeDir, 'media'],
    { getConfig, botOf },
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

  const turnGuard = createTurnState({
    getConfig, log, map, assertActive, onThinking,
    onTimeout: (chatId, key) => expireSession(chatId, key),
  })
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

  const {
    sentIds, outbound, chatLog, silenceTurn, sendText, sendVoice, sendSticker, localImageBlocked,
    sendImage, sendFile, sendReplyElements, logChat, noteTurnActivity, activity, notices, stats,
    lastSpeaker, targetOf, conversationArchive, proactiveFromChatLog, chatLogDays, chatLogOf,
    checkSendableFile, markRecalled, sendSegments, outbox, closeLogs, sendVoiceFile, flushOutbox,
    noteProactive, forgetChatLog, noteSaid, deleteChatLog,
  } = createHubOutbound({
    injectedOutbox, scopeDir, log, services, scope, instance, instanceUuid, botOf, pnow, getConfig,
    store, hooks, saidElsewhere, proactiveLogAt, cleaningFor, userName, isDisposed, faces,
    noticesFor, deliveryLifetime, stickers, tts, outputScope, outputSources, groupChatAllowed,
    membersOf, wantsOutbound, passOutbound, settleOutbound, pause,
  })
  const {
    mount, mounted, applyGroupGate, bindings, turnHooks, slowNoticeSent, clearSlowNotices,
    disposeMounts, remountAll, checkChatTool, turnContext,
  } = createSessionTools({
    turnState, botOf, turnGuard, services, instance, getConfig, hooks, log, random, outbound,
    cleaningFor, assertActive, isDisposed, buildTools, taskContext, toolsGeneration, promptBlocks,
    contextProviders, sourcesFor, outputSources, outputScope,
  }, {
    get chatOfSession() { return chatOfSession }, get tasks() { return tasks },
    get refreshChatTools() { return refreshChatTools }, get library() { return library },
  })
  let resettingSessions = false
  let resolvingSessions = 0
  const manager = createSessionManager({
    scope,
    instanceUuid,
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

  const {
    chatOfSession, turnSendersAllOwner, release, startTyping, hubBusy, stopTyping, deliver,
    transcribe, findSession, media, recall, repliedToBot, enqueue, typing, recentMediaOf,
    referenceImage, capture, simulateTurn, setOutboundEngineResolver, turnDirectFromOwner,
    onRecall, onPoke, onGroupFile, turnHasOwner, turnSenders, personaOf, isOwnedSession,
    localTranscribe, groupName,
  } = createHubDelivery({
    beginDelivery, chatLog, botOf, tts, services, getConfig, log, hooks, stickers, injectedOutbox,
    groupRefs, groupSaid, scenes, saidElsewhere, askModel, outputScope, outputSources,
    groupChatAllowed, cleaningFor, random, mood, silenceTurn, pause, sendText, sendVoice,
    sendSticker, localImageBlocked, sendImage, sendFile, sendReplyElements, logChat, onActivity,
    noteTurnActivity, isDisposed, currentMedia, store, groups, faces, activity, sentIds,
    assertActive, asr, personMeta, userName, notices, turnGuard, stats, lastSpeaker, mounted,
    turnState, sessionToChat, sessionPersona, busy, isBusy, running, systemStarting, map, scope,
  }, { get onMessage() { return onMessage }, get pushToSession() { return pushToSession } })
  const { refreshChatTools, pushToSession, clearSeed, notifyFailure, recoverInput, expireSession } = createHubDispatch({
    mounted, mount, applyGroupGate, turnSendersAllOwner, store, chatLog, groupRefs, scenes,
    groupBuf, currentMedia, outputSources, sessionToChat, turnState, bindings, log, dsh, getConfig,
    botOf, scope, sendText, stickers, activity, targetOf, assertActive, turnGuard,
    agentFor, sourcesFor, conversationArchive, noticesFor, saidElsewhere, proactiveFromChatLog,
    proactiveLogAt, turnHooks, release, startTyping, stopTyping, sendChain,
  }, { get tasks() { return tasks } })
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
    personBusy,
    resetSessions: archiveSessions,
  } = createSessionReset({
    forgetTasks: (sid) => tasks.forget(sid),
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
    currentMedia,
    scenes,
    groupBuf,
  })
  const {
    tasks,
    library,
    onMessage,
    subagent,
    background,
    directTurns,
    onSessionEvent,
    runSubagentTurn,
    disposeControl,
    subagentFor,
  } = createHubEvents({
    botOf, services, scope, dsh, log, getConfig, store, sessionToChat, turnState, bindings,
    sessions, systemFailures, systemStarting, assertActive, isDisposed, sourcesFor, deliver,
    arrivals, chatLogDays, chatLogOf, instanceUuid, instance, pnow, turnGuard, outbound, release,
    pushToSession, isMuted, transcribe, logChat, activity, onActivity, currentMedia, sendFile,
    buildTools, sendText, askModel, checkSendableFile, taskContext, map, notifyFailure,
    recoverInput, refreshChatTools, applyGroupGate, findSession, chainSend, slowNoticeSent,
    clearSlowNotices, stopTyping, mounted, conversationArchive, sendChain, hooks, groups, chatPace,
    clearMute, dislikes, personMeta, random, maybeReact, mood, memoryScore, media, faces, stickers,
    stats, recall, markRecalled, notices, noteArrival, refreshFriends, repliedToBot, sendSegments,
    outbox, enqueue, agentFor, capabilitiesOf,
  }, { get resettingSessions() { return resettingSessions } })
  function dispose() {
    if (disposed) return
    disposed = true
    disposeControl()
    subagent.dispose()
    tasks.dispose()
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

  return createHubApi({
    botOf, scope, dispose, cleaningFor, remountAll, background, targetModel, currentMedia,
    recentMediaOf, referenceImage, stickers, checkChatTool, tasks, subagent, library, capture,
    simulateTurn, onMessage, onSessionEvent, maybeReact, deliver, sendText, setOutboundGuard,
    setOutboundEngineResolver, sendVoice, sendVoiceFile, sendFile, sendSticker, sendImage,
    checkSendableFile, sendSegments, flushOutbox, noteProactive, pushToSession, directTurns,
    systemSessionCooldown, chatCooldown, sessionHealth, runSubagentTurn, subagentFor, turnContext,
    chatOfSession, turnSendersAllOwner, turnDirectFromOwner, running, turnGuard, slowNoticeSent,
    onRecall, onPoke, onGroupFile, notices, turnHasOwner, turnSenders, resetChat, resetPersonChat,
    personBusy, memoryResetAt, filterHistory, media, groupBuf, groupEngaged, ENGAGE_MS, scenes,
    personaOf, hubBusy, isOwnedSession, turnState, resetSessions, getConfig, conversationArchive,
    logChat, arrivals, chatLog, refreshFriends, isFriend, localTranscribe, ensureWorkspace,
    chatLogOf, forgetChatLog, noteSaid, chatLogDays, deleteChatLog, map, groupName, stats,
    activity, saidElsewhere, proactiveFromChatLog, groupNames,
  })
}
