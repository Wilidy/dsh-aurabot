import { isOwnerOf, isOwnerRoom } from '../../../../src/core/config/owners.ts'
import { inChatHistory } from '../../../../src/core/module/context/chat-policy.ts'
import {
  roomOf,
  isSharedRoom,
  isPrivateRoom,
  sameRoomAccount,
  sameRoomKind,
  userOf,
} from '../../../../src/core/bot/room.ts'
import { join } from 'node:path'
import { dataDir, writeJson } from '../../../../src/core/store/index.ts'
import { existsSync, readFileSync } from 'node:fs'
import { matchesMemoryKeyword } from '../../../../src/chat/memory-text.ts'
import { createConversationArchive } from '../recall.ts'
import { createChatLog } from './chatlog.ts'
import { bindDatabaseStore } from '../../../../src/core/store/database-binding.ts'
import { openEvidenceStore } from '../../../../src/core/store/evidence.ts'
import { accountJournal, messageLogOf } from '../../../../src/core/store/messages.ts'

import { personaDataRoots, listPersonas } from '../../../../src/persona/personas.ts'

let forgetRevision = 0

export function createTimeline({
  database,
  scope,
  primaryChat = true,
  logIdentity,
  getConfig,
  log,
  store,
  hooks,
  saidElsewhere,
  proactiveLogAt,
  cleaningFor,
}) {
  const { isBeforeMemoryReset, memoryCutoffs, chatDir, chatMemoryCutoff } = store

  async function openLog() {
    const db = database()
    if (!db) throw Error('数据库服务未启用')
    await messageLogOf(db, '', chatDir())
    return accountJournal(db)!
  }
  const archives = new Map<string, ReturnType<typeof createConversationArchive>>()
  const evidence = bindDatabaseStore(database, (db) =>
    openEvidenceStore(db, dataDir('conversation-context'), () => [
      ...personaDataRoots(getConfig()).map(({ id }) => id),
      ...listPersonas().map(({ id }) => id),
    ], (namespace) => {
      const identity = logIdentity?.()
      if (identity?.selfId && identity.personaId && store.archiveNamespace?.(identity.selfId) === namespace)
        return { selfId: identity.selfId, personaId: identity.personaId }
    }),
  )
  let closed = false

  let forgottenRules = null
  let rulesRevision = -1

  const forgottenFile = () => join(dataDir('conversation-context'), 'forgotten.json')

  function conversationRules() {
    if (forgottenRules === null || rulesRevision !== forgetRevision) {
      const rules = existsSync(forgottenFile())
        ? JSON.parse(readFileSync(forgottenFile(), 'utf8'))
        : []
      if (
        !Array.isArray(rules) ||
        rules.some(
          (r) =>
            !r ||
            typeof r.qq !== 'string' ||
            typeof r.query !== 'string' ||
            (r.room !== undefined && !sameRoomKind(r.room, 'private', r.qq)) ||
            !Number.isFinite(r.at),
        )
      )
        throw new Error('Conversation forget rules are corrupt; refusing recall')
      forgottenRules = rules
      rulesRevision = forgetRevision
    }
    return forgottenRules
  }

  const conversationVisible = (chatId, message) =>
    !store.rejection?.(chatId)?.evidence.includes(message.id) &&
    !isBeforeMemoryReset(chatId, message.role === 'user' ? message.speakerId : '', message.at) &&
    !conversationRules().some(
      (r) =>
        (message.contextAt ?? message.at) <= r.at &&
        (!r.room || sameRoomAccount(chatId, r.room)) &&
        (sameRoomKind(chatId, 'private', r.qq) ||
          (isSharedRoom(chatId) && message.role === 'user' && message.speakerId === r.qq)) &&
        (!r.query || matchesMemoryKeyword(message.text, r.query)),
    )

  const conversationArchive = (namespace = store.archiveNamespace?.(logIdentity?.()?.selfId) || 'account:' + (logIdentity?.()?.selfId || '')) => {
    if (closed) throw Error('Conversation timeline closed')
    if (!archives.has(namespace))
      archives.set(
        namespace,
        createConversationArchive({
          directory: dataDir('conversation-context'),
          namespace,
          store: evidence,
          visible: conversationVisible,
          visibleKey: (chatId) =>
            String(store.rejection?.(chatId)?.evidence.length || 0) + '|' + conversationRules().length + '|' + JSON.stringify(memoryCutoffs()),
        }),
      )
    return archives.get(namespace)
  }

  const emptyActivity = () => ({
    selfId: '',
    lastChatAt: 0,
    lastOwnerChatAt: 0,
    lastPrivateAt: new Map<string, number>(),
    lastBotToOwner: { at: 0, text: '' },
  })
  let login: string | undefined
  let state = emptyActivity()

  const chatLog = createChatLog({
    openLog,
    forgottenAt: (row) =>
      store.excluded?.(row.chatId, row.mid) ? row.t || 1 : conversationRules().find(
        (rule) =>
          row.t <= rule.at &&
          (!rule.room || sameRoomAccount(row.chatId, rule.room)) &&
          (sameRoomKind(row.chatId, 'private', rule.qq) ||
            (isSharedRoom(row.chatId) && row.uid === rule.qq)) &&
          (!rule.query || matchesMemoryKeyword(row.text, rule.query)),
      )?.at,
    snapshot: () => accountJournal(database()),
    primaryChat,
    logIdentity,
    getConfig,
    log,
    hooks,
    saidElsewhere,
    proactiveLogAt,
    isBeforeMemoryReset,
    chatMemoryCutoff,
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

  function activityForLogin(refresh = false) {
    if (closed) return state
    const identity = logIdentity?.()
    const selfId = identity?.selfId || ''
    if (login !== selfId) {
      login = selfId
      state = emptyActivity()
      refresh = true
    }
    if (!refresh || !selfId) return state
    const cfg = getConfig()
    for (const day of chatLogDays().slice(-3)) {
      for (const row of chatLogOf(day)) {
        const room = roomOf(row.chatId)
        if (
          room?.kind !== 'private' ||
          room.platform !== scope.platform ||
          room.botId !== scope.botId ||
          row.selfId !== selfId ||
          !inChatHistory(row, identity.chatUuid, primaryChat) ||
          row.forgottenAt
        )
          continue
        const at = Number(row.t)
        if (!Number.isFinite(at) || at <= 0) continue
        state.lastPrivateAt.set(room.id, Math.max(at, state.lastPrivateAt.get(room.id) || 0))
        if (!isOwnerOf(cfg, room.id, room.platform, room.botId)) continue
        if (row.who === 'bot') {
          if (at > state.lastBotToOwner.at)
            state.lastBotToOwner = { at, text: String(row.text || '') }
        } else {
          state.lastOwnerChatAt = Math.max(state.lastOwnerChatAt, at)
        }
      }
    }
    return state
  }

  const activity = {
    get selfId() { return activityForLogin().selfId },
    set selfId(value: string) { activityForLogin().selfId = value },
    get lastChatAt() { return activityForLogin().lastChatAt },
    set lastChatAt(value: number) { activityForLogin().lastChatAt = value },
    get lastOwnerChatAt() { return activityForLogin().lastOwnerChatAt },
    set lastOwnerChatAt(value: number) { activityForLogin().lastOwnerChatAt = value },
    get lastPrivateAt() { return activityForLogin().lastPrivateAt },
    get lastBotToOwner() { return activityForLogin().lastBotToOwner },
    set lastBotToOwner(value: { at: number; text: string }) { activityForLogin().lastBotToOwner = value },
  }

  async function markRecalled(chatId: string, mid: string, selfId: string) {
    if (!mid || mid === '0' || closed) return
    try {
      const journal = await openLog()
      const days = [...(await journal.days())].sort().slice(-2).reverse()
      for (const day of days) {
        const changed = await journal.mutate(day, (row) => {
          if (
            row.chatId !== chatId ||
            row.mid !== mid ||
            row.forgottenAt ||
            (row.selfId && row.selfId !== selfId)
          ) return
          return { ...row, forgottenAt: Date.now() }
        })
        if (changed) {
          chatLog.bumpRevision()
          break
        }
      }
    } catch (error) {
      log.warn('撤回消息标记失败：', error.message)
    }
  }

  async function forgetChatLog(qq, query = '', room?: string) {
    if (room !== undefined && !sameRoomKind(room, 'private', qq))
      throw new Error('忘记请求的用户与私聊会话不匹配')
    const rules = [
      ...conversationRules(),
      { qq: String(qq), query: String(query), at: Date.now(), ...(room && { room }) },
    ]
    writeJson(forgottenFile(), rules)
    rulesRevision = ++forgetRevision
    forgottenRules = rules
    let marked = 0
    try {
      const store = await openLog()
      for (const day of await store.days()) {
        marked += await store.mutate(day, (row) => {
          const own =
            sameRoomKind(row.chatId, 'private', qq) ||
            (isSharedRoom(row.chatId) && String(row.uid || '') === String(qq))
          if (
            row.t > rules.at(-1).at ||
            !own ||
            (room && !sameRoomAccount(room, row.chatId)) ||
            row.forgottenAt ||
            (query && !matchesMemoryKeyword(row.text, query))
          )
            return
          return { ...row, forgottenAt: Date.now() }
        })
      }
    } catch (error) {
      log.warn('标记聊天流水失败：', error.message)
    }
    if (marked) chatLog.bumpRevision()
    return marked
  }

  function noteTurnActivity(chatId, sentItems) {
    activity.lastChatAt = Date.now()
    if (isPrivateRoom(chatId)) activity.lastPrivateAt.set(userOf(chatId), Date.now())
    if (isOwnerRoom(getConfig(), chatId)) {
      activity.lastBotToOwner = {
        at: Date.now(),
        text: sentItems
          .filter((i) => i.kind === 'text' || i.kind === 'voice')
          .map((i) => i.value)
          .join('\n'),
      }
    }
  }
  activityForLogin()

  void Promise.resolve()
    .then(() => openLog())
    .then(() => activityForLogin(true))
    .catch(() => {})
  function closeLogs() {
    if (closed) return
    closed = true
    state = emptyActivity()
    for (const archive of archives.values()) archive.close()
    archives.clear()
  }
  return { conversationArchive, activity, chatLog, markRecalled, forgetChatLog, noteTurnActivity, closeLogs }
}
