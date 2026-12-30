import { canUpdateChat, forgetGlimpses, recentGlimpses } from './chat-impression.ts'
import { parseGlimpse } from '../../../../src/chat/reply/format/glimpse.ts'
import { isSecretMemory } from '../../../../src/core/store/memory-visibility.ts'
import { isChatId } from '../../../../src/core/bot/id.ts'
import type { Impressions } from '../../../../src/core/store/migrations/v1-impressions.ts'
import { roomKey, sameRoomKind } from '../../../../src/core/bot/room.ts'
import type { MemoryState } from '../../../../src/types/memory.ts'
import type { ClearPersonMemoryOptions, DeletePersonOptions, SetNoMemoryOptions } from './types.ts'
import { relationHas } from './query/query.ts'
import { removePersonCard } from './person-cards.ts'

export function createPersonMemory({
  isClosed, getConfig, forgottenAt, load, remembers, save, bumpForgetVersion, hintCache, recallLog,
  saveRecalls, cardsDir, log, syncCard, isOwner, hub, allowedPerson,
}: Record<string, any> & { load: () => MemoryState }) {
  function recordGlimpse(chatId: string, raw: string, speakers: string[], contextAt?: number) {
    if (isClosed() || getConfig().memory?.enabled === false) return false
    if (contextAt != null && speakers?.some(id => (forgottenAt.get(id) ?? -1) >= contextAt)) return false
    const item = parseGlimpse(raw)
    if (!item || !speakers?.length) return false
    const state = load()
    const chat = state.chats?.[chatId] || {}
    if (!canUpdateChat(getConfig().memory, chat, chatId) ||
        speakers.some(id => !id || !remembers(id, state))) return false
    const at = Date.now()
    const previous = recentGlimpses(chat, at)
    if (previous.some(g => g.text === item.text)) return false
    if (previous.some(g => g.kind === item.kind && at - g.at < 60_000)) return false
    state.chats ||= {}
    state.chats[chatId] = { ...chat, updatedAt: at,
      visits: (chat.visits || 0) + 1, lastParticipated: at,
      affinity: Math.min(100, (chat.affinity || 0) + (item.kind === 'friend' ? 1 : 0)),
      glimpses: [{ ...item, at, speakers }, ...previous].slice(0, 5) }
    state.rev = (state.rev || 0) + 1
    save(state)
    return true
  }

  function clearShortTerms(state, id) {
    forgetGlimpses(state, id)
    for (const room of Object.keys(state.shortTerm || {}))
      if (sameRoomKind(room, 'private', id)) delete state.shortTerm[room]
  }

  function clearPersonMemory(
    id,
    { keepNoMemory = false, reset = false }: ClearPersonMemoryOptions = {},
  ) {
    bumpForgetVersion(id)
    const s = load()
    const names = [s.profiles?.[id]?.name, s.profiles?.[id]?.alias].filter(Boolean)
    const noMemory = keepNoMemory && !remembers(id, s)
    const aboutPerson = (entry) => String(entry.about || '') === id
    const fromPrivateChat = (entry) => sameRoomKind(entry.chatId, 'private', id)
    const removeItem = (entry) => aboutPerson(entry) || (reset && fromPrivateChat(entry))
    const removeGist = (entry) => aboutPerson(entry) || fromPrivateChat(entry)
    const removedIds = reset
      ? new Set(
          [...s.items.filter(removeItem), ...(s.gists || []).filter(removeGist)].map(
            (entry) => entry.id,
          ),
        )
      : null
    s.items = s.items.filter((entry) => !removeItem(entry))
    s.gists = (s.gists || []).filter((entry) => !removeGist(entry))
    s.relations = (s.relations || []).filter(
      (entry) => !relationHas(entry, id, names) && !(reset && fromPrivateChat(entry)),
    )
    for (const key of ['profiles', 'dirtyProfiles']) delete s[key]?.[id]
    for (const table of [s.insights, s.insightNames, s.styles,s.rhythms]) {
      for (const key of Object.keys(table || {}))
        if (sameRoomKind(key, 'private', id)) delete table[key]
    }
    if (noMemory) {
      s.profiles ||= {}
      s.profiles[id] = { noMemory: true }
    }
    if (reset) {
      const rooms = new Set(
        [...Object.keys(s.chats || {}), ...Object.keys(s.reflectedAt || {})].filter((key) =>
          sameRoomKind(key, 'private', id),
        ),
      )
      for (const chatId of rooms) {
        delete s.chats?.[chatId]
        delete s.reflectedAt?.[chatId]
        for (const key of Object.keys(s.badBatches || {}))
          if (key.includes(':' + chatId + ':')) delete s.badBatches[key]
        for (const key of ['gistParts', 'gistDone']) {
          for (const chats of Object.values(s[key] || {})) if (chats) delete chats[chatId]
        }
      }
    } else delete s.gistParts
    s.rev = (s.rev || 0) + 1
    clearShortTerms(s, id)
    save(s)
    hintCache.tail = hintCache.cross = null
    if (removedIds) {
      for (let i = recallLog.length - 1; i >= 0; i--) {
        const { where, hits = [] } = recallLog[i]
        if (
          sameRoomKind(String(where ?? '').split('（')[0], 'private', id) ||
          hits.some((hit) => removedIds.has(hit.id))
        )
          recallLog.splice(i, 1)
      }
    } else recallLog.length = 0
    saveRecalls()
    if (!noMemory) {
      try {
        removePersonCard(cardsDir, id)
      } catch (error) {
        log?.warn?.('移除人物卡文件失败：' + error.message)
      }
    } else {
      syncCard(id)
    }
  }

  async function deletePerson(qq, { keepNoMemory = false }: DeletePersonOptions = {}) {
    const id = String(qq || '')
    if (!isChatId(id)) return { ok: false, message: '用户 ID 不对' }
    if (isOwner(id)) return { ok: false, message: '不能删除主人' }
    clearPersonMemory(id, { keepNoMemory })
    const marked = (await hub?.forgetChatLog?.(id)) || 0
    return { ok: true, message: '已删除这个人的记忆', marked }
  }

  function resetPerson(qq) {
    if (!isChatId(qq)) return { ok: false, message: '请输入用户 ID' }
    const result = hub.resetPersonChat(qq)
    if (!result.ok) return result
    clearPersonMemory(qq, { keepNoMemory: true, reset: true })
    return { ok: true, message: '已清理 ' + qq + ' 的记忆，下次私聊将从新会话开始' }
  }

  async function setNoMemory(qq, enabled, { deleteExisting = false }: SetNoMemoryOptions = {}) {
    const id = String(qq || '')
    if (!isChatId(id) || typeof enabled !== 'boolean')
      return { ok: false, message: '用户 ID 或开关不对' }
    if (isOwner(id)) return { ok: false, message: '不能对主人设置不再记住' }
    bumpForgetVersion(id)
    const s = load()
    s.profiles ||= {}
    s.profiles[id] = { ...(s.profiles[id] || {}), noMemory: enabled }
    if (enabled) {
      clearShortTerms(s, id)
      delete s.dirtyProfiles?.[id]
      for (const m of s.items) if (String(m.about || '') === id) delete m.followUp
    }
    delete s.gistParts
    s.rev = (s.rev || 0) + 1
    save(s)
    hintCache.tail = hintCache.cross = null
    if (enabled && deleteExisting) {
      const result = await deletePerson(id, { keepNoMemory: true })
      if (!result.ok) return result
    }
    syncCard(id)
    return {
      ok: true,
      message: enabled ? '以后不再留下这个人的记忆' : '已恢复记住，以后的互动会照常留下记忆',
    }
  }

  function importImpressions({ people, groups, items }: Impressions, botId: string) {
    const state = load()
    state.profiles ||= {}
    state.chats ||= {}
    const imported: string[] = []
    let chats = 0
    for (const [id, profile] of Object.entries(people)) {
      if (state.profiles[id] || !remembers(id, state)) continue
      state.profiles[id] = { at: Date.now(), ...profile }
      imported.push(id)
    }
    for (const [id, group] of Object.entries(groups)) {
      const key = roomKey({ type: 'group', id, platform: 'qq', botId })
      if (state.chats[key]) continue
      state.chats[key] = { updatedAt: Date.now(), ...group }
      chats++
    }
    const known = new Map(state.items.map(item => [item.id, item]))
    const refresh = new Set<string>()
    let entries = 0
    for (const source of items) {
      const item = { ...source }
      if (source.chatId) {
        const [kind, id] = source.chatId.split(':')
        item.chatId = roomKey({ type: kind === 'group' ? 'group' : 'private', id, platform: 'qq', botId })
      }
      if (!allowedPerson(item, state) || !remembers(item.speaker, state)) continue
      const existing = known.get(item.id)
      if (existing) {
        if (
          existing.forgottenAt ||
          existing.chatId !== item.chatId ||
          existing.about !== item.about ||
          existing.speaker !== item.speaker ||
          existing.scope !== item.scope ||
          existing.source !== item.source
        ) continue
        let changed = false
        for (const field of ['pin', 'pinOrder', 'cls'] as const) {
          if (existing[field] !== undefined || item[field] === undefined) continue
          Object.assign(existing, { [field]: item[field] })
          changed = true
        }
        if (changed) {
          entries++
          if (existing.about && isSecretMemory(existing)) refresh.add(existing.about)
        }
        continue
      }
      state.items.push(item)
      known.set(item.id, item)
      entries++
    }
    if (imported.length || chats || entries) {
      state.rev = (state.rev || 0) + 1
      save(state)
      hintCache.tail = hintCache.cross = null
      for (const id of refresh) syncCard(id, state)
    }
    return { imported, chats, entries }
  }

  return { recordGlimpse, deletePerson, resetPerson, setNoMemory, importImpressions }
}
