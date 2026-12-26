import { selfName } from '../../../src/persona/personas.ts'
import { createTimeline } from './store/timeline.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { checkAllowed, isOwner } from '../../../src/chat/policy/rules/access.ts'
import { currentPromptSources } from '../../../src/security/leak-guard.ts'
import { noticeText } from '../../../src/chat/reply/notices/index.ts'
import { createOutbound } from './delivery/outbound.ts'
import { createStats } from './store/stats.ts'
import { createOutbox } from './delivery/outbox.ts'
import { createNoticeHandler } from './events/notices.ts'

export function createHubOutbound({
  injectedOutbox, scopeDir, log, services, scope, instance, instanceUuid, botOf, pnow, getConfig,
  store, hooks, saidElsewhere, proactiveLogAt, cleaningFor, userName, isDisposed, faces,
  noticesFor, deliveryLifetime, stickers, tts, outputScope, outputSources, groupChatAllowed,
  membersOf, wantsOutbound, passOutbound, settleOutbound, pause,
}) {
  const sentIds = new Set()
  const outbox =
    injectedOutbox ??
    createOutbox({ file: dataDir(...scopeDir, 'outbox.json'), log: log.child?.('outbox') ?? log })
  const stats = createStats({ file: dataDir(...scopeDir, 'stats.json'), log })
  const { conversationArchive, activity, chatLog, markRecalled, forgetChatLog, noteTurnActivity, closeLogs } =
    createTimeline({
      database: () => services?.('database'),
      scope,
      primaryChat: !instance,
      logIdentity: (includeName = false) => ({
        ...(instanceUuid && { chatUuid: instanceUuid }),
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

  return {
    sentIds, outbound, chatLog, silenceTurn, sendText, sendVoice, sendSticker, localImageBlocked,
    sendImage, sendFile, sendReplyElements, logChat, noteTurnActivity, activity, notices, stats,
    lastSpeaker, targetOf, conversationArchive, proactiveFromChatLog, chatLogDays, chatLogOf,
    checkSendableFile, markRecalled, sendSegments, outbox, closeLogs, sendVoiceFile, flushOutbox,
    noteProactive, forgetChatLog, noteSaid, deleteChatLog,
  }
}
