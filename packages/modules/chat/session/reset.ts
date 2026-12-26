import {
  archiveHarnessSession,
  mappedIds,
  rememberSessions,
  sameProfile,
  instanceProfile,
  type SessionAccount,
} from './ownership.ts'
import { roomKey } from '../../../../src/core/bot/room.ts'
import { sessionKey } from '../context/context.ts'
import type { createSessionStore } from '../store/sessions.ts'

export function storedReset(store: ReturnType<typeof createSessionStore>, dsh, log) {
  const { map, updateMap } = store
  function resetChat(chatId: string, cutoff: number, release?: (key: string) => void) {
    const reg = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
    let entry
    updateMap((m) => {
      entry = m.chats[chatId]
      if (!entry && !cutoff) return false
      if (cutoff) m.memoryCutoffs = { ...m.memoryCutoffs, [chatId]: cutoff }
      rememberSessions(m, chatId, entry)
      delete m.chats[chatId]
      return true
    })
    if (!entry && !cutoff) return false
    const sessions = mappedIds(entry)
    for (const sessionId of sessions) {
      const key = sessionKey(sessionId)
      release?.(key)
      try {
        Promise.resolve(reg.archiveSession(sessionId))
          .then((result) => {
            if (result === false || result?.ok === false) throw new Error('宿主拒绝归档')
            updateMap((latest) => {
              if (!latest.bindings?.[key]) return false
              delete latest.bindings[key]
              return true
            })
          })
          .catch((error) => log.debug('归档会话失败：', error.message))
      } catch (error) {
        log.debug('归档会话失败：', error.message)
      }
    }
    return true
  }

  async function resetSessions(account: SessionAccount, runtime?: {
    busy: (room: string) => boolean
    forget: (room: string) => void
    release: (key: string) => void
  }) {
    const reg = dsh.workspaceRegistry || dsh.get('workspaceRegistry')
    const targets = new Map<string, string>()
    const logins = new Set<string>()
    const before = map()
    for (const [chatId, entry] of Object.entries(before.chats))
      rememberSessions(before, chatId, entry)
    for (const binding of Object.values(before.bindings || {})) {
      if (!sameProfile(binding, account)) continue
      if (binding.selfId) logins.add(binding.selfId)
      const chat = binding.chatId
      if (runtime?.busy(chat)) {
        return { ok: false, message: '该机器人正在处理消息，请等回复结束后再重试' }
      }
      targets.set(sessionKey(binding.sessionId), binding.sessionId)
    }
    if (!account.selfId && logins.size > 1 && !instanceProfile(account.botId)) {
      return { ok: false, message: '此实例使用过多个机器人账号，请在机器人登录后重试' }
    }
    if (!targets.size) return { ok: true, message: '该机器人还没有绑定的 Harness 会话' }

    const registered = new Map<string, string>()
    for (const ws of reg?.list?.() || []) {
      for (const sid of ws.sessionIds || []) registered.set(sessionKey(sid), sid)
    }
    const archived = new Set<string>()
    for (const [key, sid] of targets) {
      try {
        await archiveHarnessSession(reg, registered.get(key) || sid)
        archived.add(key)
      } catch (error) {
        log.warn?.('Harness 会话 ' + sid + ' 归档失败：' + error.message)
      }
    }

    updateMap((state) => {
      let changed = false
      for (const [chat, entry] of Object.entries(state.chats)) {
        const ids = mappedIds(entry)
        if (!ids.some((sid) => archived.has(sessionKey(sid)))) continue
        rememberSessions(state, chat, entry)
        const remaining = ids.filter((sid) => !archived.has(sessionKey(sid)))
        if (remaining.length) {
          entry.sessions = Object.fromEntries(
            Object.entries(entry.sessions || {}).filter(([, sid]) => !archived.has(sessionKey(sid))),
          )
          if (archived.has(sessionKey(entry.sessionId))) {
            delete entry.sessionId
          }
        } else {
          runtime?.forget(chat)
          delete state.chats[chat]
        }
        changed = true
      }
      for (const key of archived) {
        if (!state.bindings?.[key]) continue
        delete state.bindings[key]
        changed = true
      }
      return changed
    })
    for (const key of archived) runtime?.release(key)
    const failed = targets.size - archived.size
    log.info(
      account.platform + '/' + account.botId + ' 已归档 ' + archived.size + ' 个 Harness 会话',
    )
    return {
      ok: !failed,
      message: failed
        ? '已归档 ' + archived.size + ' 个会话，另有 ' + failed + ' 个未归档，可重试'
        : '已归档 ' + archived.size + ' 个会话，下一条消息会开启新会话',
    }
  }

  return { resetChat, resetSessions }
}

export function createSessionReset({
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
  scenes = undefined,
  forgetTasks = (_sid: string) => {},
  groupBuf,
}) {
  const stored = storedReset(store, dsh, log)
  const { mounted, unmount, clearSlowNotices } = bindings
  const { busy, busyTurns, busySessions, pending, running, isBusy } = turnGuard

  function resetChat(chatId, { memoryResetAt: cutoff = 0 }: { memoryResetAt?: number } = {}) {
    scenes?.forgetRoom(chatId)
    groupBuf?.delete(chatId)
    const batch = pending.get(chatId)
    if (batch) {
      clearTimeout(batch.timer)
      pending.delete(chatId)
    }
    const turn = busyTurns.get(chatId)
    if (turn) {
      turn.superseded = true
      turn.delivery?.abort()
    }
    const changed = stored.resetChat(chatId, cutoff, key => {
      forgetTasks(key)
      sessionToChat.delete(key)
      turnState.delete(key)
      if (cutoff) {
        const rec = mounted.get(key)
        if (rec) unmount(rec)
        mounted.delete(key)
        clearSeed(key)
        clearSlowNotices(key)
        stopTyping(key)
      }
    })
    if (!changed) return false
    if (cutoff) chatLog.bumpRevision()
    outputSources.delete(chatId)
    log.info(`${chatId} 重新开始`)
    return true
  }

  function personBusy(qq) {
    const chatId = roomKey({ ...scope, type: 'private', id: String(qq) })
    return isBusy(chatId) || running.has(chatId) || sendChain.has(chatId) || isCreating(chatId)
  }

  function resetPersonChat(qq, cutoff = Date.now()) {
    const chatId = roomKey({ ...scope, type: 'private', id: String(qq) })
    if (personBusy(qq)) {
      return { ok: false, message: '该私聊正在回复，请等这轮结束后再清理' }
    }
    scenes?.forgetPerson(String(qq))
    resetChat(chatId, { memoryResetAt: cutoff })
    clearTimeout(pending.get(chatId)?.timer)
    pending.delete(chatId)
    busy.delete(chatId)
    busyTurns.delete(chatId)
    busySessions.delete(chatId)
    noticesFor.delete(chatId)
    chatLog.clearProactive(chatId)
    currentMedia()?.clear(chatId)
    for (const [groupId, entries] of groupBuf) {
      groupBuf.set(
        groupId,
        entries.filter((entry) => entry.uid !== qq || entry.t > cutoff),
      )
    }
    return { ok: true }
  }

  function resetSessions(account: SessionAccount) {
    return stored.resetSessions(account, {
      busy: chat => isBusy(chat) || running.has(chat) || sendChain.has(chat) || isCreating(chat) || pending.has(chat),
      forget: chat => {
        outputSources.delete(chat)
        scenes?.forgetRoom(chat)
        groupBuf?.delete(chat)
      },
      release: key => {
        forgetTasks(key)
        const rec = mounted.get(key)
        if (rec) unmount(rec)
        mounted.delete(key)
        sessionToChat.delete(key)
        store.sessionAccounts.delete(key)
        store.sessionPersona.delete(key)
        turnState.delete(key)
        clearSeed(key)
        clearSlowNotices(key)
        stopTyping(key)
      },
    })
  }

  return { resetChat, resetPersonChat, personBusy, resetSessions }
}
