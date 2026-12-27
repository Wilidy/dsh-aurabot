import { createModelAlerts } from './turn/model-alerts.ts'
import { sessionKey } from './context/context.ts'
import { accountOwners } from '../../../src/core/config/owners.ts'
import { createTurnSubmission } from './turn/submit.ts'
import { convertsGif } from '../../../src/core/message/media/preview.ts'

export function createHubDispatch({
  mounted, mount, applyGroupGate, turnSendersAllOwner, store, chatLog, groupRefs, scenes,
  groupBuf, currentMedia, outputSources, sessionToChat, turnState, bindings, log, dsh, getConfig,
  botOf, scope, sendText, stickers, activity, targetOf, assertActive, turnGuard,
  agentFor, sourcesFor, conversationArchive, noticesFor, saidElsewhere, proactiveFromChatLog,
  proactiveLogAt, turnHooks, release, startTyping, stopTyping, sendChain,
}, links) {
  function refreshTools(key: string) {
    const rec = mounted.get(key)
    if (rec) mount(rec.agent, rec.chat, rec.level)
  }
  function refreshChatTools(key: string) {
    refreshTools(key)
    if (mounted.get(key)?.chat.kind === 'group') applyGroupGate(key, turnSendersAllOwner(key))
  }
  function detachSession(chatId, key) {
    outputSources.delete(chatId)
    sessionToChat.delete(key)
    store.sessionAccounts.delete(key)
    store.sessionPersona.delete(key)
    turnState.delete(key)
    clearSeed(key)
    stopTyping(key)
    bindings.slowNoticeSent.delete(key)
    bindings.clearSlowNotices(key)
    const rec = mounted.get(key)
    if (rec) bindings.unmount(rec)
    mounted.delete(key)
  }
  function expireSession(chatId, key) {
    const agent = mounted.get(key)?.agent
    const state = turnState.get(key)
    store.updateMap((map) => {
      const entry = map.chats[chatId]
      if (!entry || sessionKey(entry.sessionId) !== key) return false
      delete entry.sessionId
      for (const [mode, id] of Object.entries(entry.sessions || {})) {
        if (sessionKey(id) === key) delete entry.sessions[mode]
      }
      if (!Object.keys(entry.sessions || {}).length) delete map.chats[chatId]
      return true
    })
    sendChain.delete(chatId)
    detachSession(chatId, key)
    try {
      void Promise.resolve(agent?.cancel?.({ kind: 'user' })).catch(error =>
        log.warn(chatId + '：取消超时会话失败', error.message))
    } catch (error) {
      log.warn(chatId + '：取消超时会话失败', error.message)
    }
    state?.onTurnEnd?.({ ok: false, error: '本轮已超时' })
    turnHooks?.clearTurnReminders?.(chatId)
  }
  function recoverInput(chatId, key, batch) {
    const record = store.rejectInput(chatId, key, batch)
    if (!record) return
    chatLog.bumpRevision()
    groupRefs.delete(chatId)
    scenes.forgetRoom(chatId)
    const keep = (groupBuf.get(chatId) || []).filter(row => !store.excluded(chatId, row.mid))
    for (const row of keep) if (store.excluded(chatId, row.replyId)) row.quote = null
    if (groupBuf.has(chatId)) groupBuf.set(chatId, keep)
    currentMedia()?.discard(chatId, new Set(batch.ids.map(String)))
    detachSession(chatId, key)
    log.warn(chatId + '：模型服务拒绝输入，已隔离本轮，连续 ' + record.failures + ' 次')
    void Promise.resolve().then(() =>
      (dsh.workspaceRegistry || dsh.get('workspaceRegistry'))?.archiveSession?.(record.sessionId)
    ).catch(() => log.warn('被拒绝的会话已断开，宿主归档失败'))
    if (record.failures === 3 && !getConfig().debug) {
      const account = botOf()
      const owner = accountOwners(getConfig(), scope.platform, scope.botId).find(row => (row.role ?? 5) === 5)
      if (account && owner) void Promise.resolve().then(() => account.sendPrivateMessage(owner.userId,
        '有一个会话连续三次被模型服务拒绝输入，已暂停历史补看。下一条新消息会继续尝试正常对话。'
      )).catch(() => log.warn('输入拒绝提醒未送达'))
    }
  }
  const notifyFailure = createModelAlerts({ getConfig, sendText, log })
  const { pushToSession, clearSeed } = createTurnSubmission({
    notifyFailure,
    recoverInput,
    prepareImages: async (content) => {
      const account = currentMedia()
      if (!account) return
      const settings = getConfig().stickers
      if (!settings?.enabled) return
      const review = await account.imageNotes.prepare(content, stickers?.library?.(), {
        mode: settings?.receiveMode,
        preserveGif: !convertsGif(dsh),
        labels: stickers?.labels?.(),
        recognize: settings.caption ? stickers?.recognize : undefined,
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
      deliveryKey: chatLog.deliveryKey,
      deliveryCorrection: chatLog.deliveryCorrection,
      pendingReview: chatLog.pendingReview,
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
    taskNotice: (room, uid) => links.tasks.coordination.takeNotice(room, uid),
  })

  return { refreshChatTools, pushToSession, clearSeed, notifyFailure, recoverInput, expireSession }
}
