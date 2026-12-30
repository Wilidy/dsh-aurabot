import { hasFullAccess } from '../../../src/core/config/permissions.ts'
import { isSharedRoom } from '../../../src/core/bot/room.ts'
import { cleanOutboundText } from '../../../src/chat/reply/index.ts'
import { sessionKey } from './context/context.ts'
import { conversationTools } from './hub-tools.ts'

export function createHubApi({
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
}) {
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
    checkChatTool,
    previewChatTools(room: string, user: string) {
      const { utilities, task } = conversationTools(tasks, library, () => ({ room, user, rank: 5 }))
      const brief = ({ name, summary, description, always, parameters, output }) => ({
        name, summary, description, always, input: parameters, output: output?.schema,
      })
      return { utilities: utilities.map(brief), task: task && brief(task) }
    },
    recheckTasks() { tasks.recheck(); subagent.recheck() },
    taskHandoffs: tasks.coordination.handoffs,
    listAssets: library.list,
    readAsset: async (room, id) => (await library.read(room, id))?.bytes,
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
    proactiveCooldown: directTurns.proactiveCooldown,
    runTurnInChat: directTurns.runTurnInChat,
    receiveOwnerMessage: directTurns.receiveOwnerMessage,
    runSystemTurn: background.runSystemTurn,
    systemSessionCooldown,
    chatCooldown,
    sessionHealth,
    runSubagentTurn,
    subagentFor,
    trustedTurn(sessionId) {
      const chatId = chatOfSession(sessionId)
      if (!chatId) return false
      const { session } = turnContext({ sessionId, chat: { chatId } })
      if (!session.platformTurn || !session.userId || session.participantRanks.length !== 1) return false
      const source = session.sourceMessage(session.messageId)
      return source?.userId === session.userId && hasFullAccess(source.authority) &&
        hasFullAccess(session.authority)
    },
    turnAuthority: (sessionId) =>
      turnContext({ sessionId, chat: { chatId: chatOfSession(sessionId) } }).session.authority,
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
    personBusy,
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
    taskRoundState: sid => {
      const guard = turnState.get(sessionKey(sid))?.taskRound
      return guard?.stopped ? 'stopped' : guard?.closed ? 'closed' : undefined
    },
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

    saidElsewhereOf: (chatId) => (saidElsewhere.get(chatLog.deliveryKey(String(chatId))) || []).map((x) => x.text),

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
