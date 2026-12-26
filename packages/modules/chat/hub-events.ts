import { participantRank } from './turn/principals.ts'
import { inChatHistory } from '../../../src/core/module/context/chat-policy.ts'
import { createDirectTurns, revisitHistory } from './turn/direct.ts'
import { createBackgroundTurns } from './turn/background.ts'
import { createIncomingMessages } from './events/message.ts'
import { createTurnEvents } from './turn/events.ts'
import { targetForAccount } from '../../../src/core/bot/room.ts'
import { createSubagent } from './subagent/index.ts'
import { mediaLibrary } from './media/library.ts'
import { createTasks } from './subagent/tasks.ts'

export function createHubEvents({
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
}, links) {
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
    scope,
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
    background,
    deliver,
    isDisposed,
    targetForRoom: (id) => targetForAccount(id, botOf()),
    arrival: (id) => arrivals.get(id) || 0,
    recent: (id, revisit) => {
      const rows = chatLogDays()
        .slice(-2)
        .flatMap((day) => chatLogOf(day))
        .filter((row) => inChatHistory(row, instanceUuid, !instance) && row.chatId === id &&
          row.selfId === botOf()?.selfId && row.personaId === pnow() && !row.forgottenAt && row.text)
      if (revisit) return revisitHistory(rows, revisit, botOf()?.selfId, pnow())
      return rows
        .slice(-10)
        .map((row) => ({
          role: row.who === 'bot' ? 'assistant' : 'user',
          text: String(row.text).slice(0, 240),
          at: row.t,
        }))
    },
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
  const library = mediaLibrary({ currentMedia, getConfig, botOf, store, dsh })
  const rankOf = (target, userId) => participantRank(services?.('session-authority'), target, userId)
  const tasks = createTasks({
    scope, instance, getConfig, botOf, dsh, log, sendFile, buildTools,
    collaboration: { sendText, askModel, muted: isMuted, checkSendableFile },
    current: (room, sid, task) => {
      if (links.resettingSessions || !turnGuard.isCurrentSession(room, sid)) return false
      if (!taskContext) return true
      const context = taskContext(room, task.user)
      return !!context && context.route === task.route && context.persona === map().chats[room]?.personaId
    },
    wake: (room, prompt, review) => {
      const run = () => directTurns.runTaskReview(room, prompt, review)
      if (!taskContext) return run()
      const task = tasks.review(review.id)
      const context = task && taskContext(room, task.user)
      if (!context || context.route !== task.route || !review.current()) return { ok: false, reason: 'disabled' }
      return context.run(run)
    },
    rankOf,
  })
  const { onSessionEvent } = createTurnEvents({
    notifyFailure,
    recoverInput,
    refreshQueuedTools: refreshChatTools,
    closeGroupGate: (key) => applyGroupGate(key, false),
    isDisposed,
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
      cancelTask: tasks.cancelText,
      stats,
      logChat,
      recall,
      markRecalled,
      recordNotice: notices.onNotice,
      noteArrival,
      refreshFriends,
      repliedToBot,
      sendText,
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
  })
  const { subagentFor, runSubagentTurn } = subagent

  return {
    tasks, library, onMessage, subagent, background, directTurns, onSessionEvent, runSubagentTurn,
    subagentFor,
  }
}
