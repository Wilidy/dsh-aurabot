import { createModelAlerts } from './turn/model-alerts.ts'
import { accountOwners } from '../../../src/core/config/owners.ts'
import { createTurnSubmission } from './turn/submit.ts'
import { convertsGif } from '../../../src/core/message/media/preview.ts'

export function createHubDispatch({
  mounted, mount, applyGroupGate, turnSendersAllOwner, store, chatLog, groupRefs, scenes,
  groupBuf, currentMedia, outputSources, sessionToChat, turnState, bindings, log, dsh, getConfig,
  botOf, scope, sendText, stickers, activity, targetOf, assertActive, turnGuard,
  agentFor, sourcesFor, conversationArchive, noticesFor, saidElsewhere, proactiveFromChatLog,
  proactiveLogAt, turnHooks, release, startTyping,
}, links) {
  function refreshTools(key: string) {
    const rec = mounted.get(key)
    if (rec) mount(rec.agent, rec.chat, rec.level)
  }
  function refreshChatTools(key: string) {
    refreshTools(key)
    if (mounted.get(key)?.chat.kind === 'group') applyGroupGate(key, turnSendersAllOwner(key))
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
    outputSources.delete(chatId)
    sessionToChat.delete(key)
    store.sessionAccounts.delete(key)
    store.sessionPersona.delete(key)
    turnState.delete(key)
    clearSeed(key)
    const rec = mounted.get(key)
    if (rec) bindings.unmount(rec)
    mounted.delete(key)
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

  return { refreshChatTools, pushToSession, clearSeed, notifyFailure, recoverInput }
}
