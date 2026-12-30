import { hasFullAccess } from '../../../src/core/config/permissions.ts'
import { createMessageMedia } from './media/context.ts'
import { createTurnQueue } from './turn/queue.ts'
import { targetForAccount } from '../../../src/core/bot/room.ts'
import { parseReply, bubbleDelay, itemsToLine, cleanOutboundSegments, tidyPunctuation, hasSuspectTagShape } from '../../../src/chat/reply/index.ts'
import { groupResponseMode, isOwner } from '../../../src/chat/policy/rules/access.ts'
import { guardOutgoing } from '../../../src/chat/inbound/hooks/guard.ts'
import { currentPromptSources } from '../../../src/security/leak-guard.ts'
import { createDeliver } from './delivery/deliver.ts'
import { createGroupEvents } from './events/group.ts'
import { createSessionQuery } from './session/query.ts'
import { createTyping } from './media/typing.ts'
import { createCapture } from './turn/capture.ts'
import { captureStore, sessionKey, simulationStore } from './context/context.ts'

export function createHubDelivery({
  beginDelivery, chatLog, botOf, tts, services, getConfig, log, hooks, stickers, injectedOutbox,
  groupRefs, groupSaid, scenes, saidElsewhere, askModel, outputScope, outputSources,
  groupChatAllowed, cleaningFor, random, mood, silenceTurn, pause, sendText, sendVoice,
  sendSticker, localImageBlocked, sendImage, sendFile, sendReplyElements, logChat, onActivity,
  noteTurnActivity, isDisposed, currentMedia, store, groups, faces, activity, sentIds,
  assertActive, asr, personMeta, userName, notices, turnGuard, stats, lastSpeaker, mounted,
  turnState, sessionToChat, sessionPersona, busy, isBusy, running, systemStarting, map, scope,
}, links) {
  const deliverMod = createDeliver({
    beginDelivery,
    recordReview: chatLog.recordReview,
    botOf,
    canRenderVoice: tts?.canRender,
    authorityOf: (scope, message) => services?.('session-authority')?.read(scope, message),
    getConfig,
    log,
    hooks,
    stickers,
    outbox: injectedOutbox,
    groupRefs,
    groupSaid,
    scenes,
    saidElsewhere,
    deliveryKey: chatLog.deliveryKey,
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
  const { setOutboundEngineResolver } = deliverMod
  function deliver(chatId, text, opts = {} as any) {
    const token = opts.replyToken
    const persona = token?.personaId || store.pnow()
    const login = token?.login || botOf()?.selfId
    const send = () => {
      if (isDisposed() || botOf()?.selfId !== login || token?.superseded)
        return Promise.resolve({ silent: true })
      const state = hooks?.attention?.room(persona, chatId, login)
      if (
        token?.sceneMode === 'interject' &&
        !token.sent &&
        ((state?.scene && state.scene !== token.sceneId) ||
          scenes?.isRelevant?.(token.sceneScope, token.sceneId) === false)
      ) {
        token.onDiscard?.('话题已切换')
        return Promise.resolve({ silent: true })
      }
      return deliverMod.deliver(chatId, text, opts)
    }
    return hooks?.attention ? hooks.attention.speak(persona, chatId, login, send) : send()
  }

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
    onMessage: (event) => links.onMessage(event),
    log,
  })
  const { enqueue, release, recall } = createTurnQueue({
    getConfig,
    log,
    isDisposed,
    turnGuard,
    groups,
    stats,
    groupPrompt,
    lastSpeaker,
    pushToSession: (chat, content, senderId, options) =>
      links.pushToSession(chat, content, senderId, options),
    canSteer: (chatId: string) => {
      const key = turnGuard.running.get(chatId)
      const agent = key && mounted.get(key)?.agent
      return Boolean(agent?.inbox && typeof agent.steer === 'function')
    },
    cancelActiveTurn: (chatId: string) => {
      const key = turnGuard.busySessions.get(chatId) || turnGuard.running.get(chatId)
      const rec = key ? mounted.get(key) : null
      if (rec?.agent && typeof rec.agent.cancel === 'function') {
        void Promise.resolve(rec.agent.cancel({ kind: 'user' })).catch(() => {})
      }
    },
  })

  const typing = createTyping({
    isDisposed, getConfig, bot: botOf,
    service: () => services?.('chat-typing'),
  })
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
          hasFullAccess(authority.read(
            { platform: target.platform, botId: target.botId },
            { type: target.type, channelId: target.id, userId },
          )),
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

  return {
    chatOfSession, turnSendersAllOwner, release, startTyping, hubBusy, stopTyping, deliver,
    transcribe, findSession, media, recall, repliedToBot, enqueue, typing, recentMediaOf,
    referenceImage, capture, simulateTurn, setOutboundEngineResolver, turnDirectFromOwner,
    onRecall, onPoke, onGroupFile, turnHasOwner, turnSenders, personaOf, isOwnedSession,
    localTranscribe, groupName,
  }
}
