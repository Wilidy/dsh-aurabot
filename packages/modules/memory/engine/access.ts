import { isSecretMemory } from '../../../../src/core/store/memory-visibility.ts'
import { isChatId } from '../../../../src/core/bot/id.ts'
import { ownerId } from '../../../../src/core/config/owners.ts'
import { roomOf, roomId, isPrivateRoom, isSharedRoom } from '../../../../src/core/bot/room.ts'
import type { MemoryState } from '../../../../src/types/memory.ts'
import { relationHas } from './query/query.ts'

export function createMemoryAccess({
  getConfig, load, blocked, hub, currentForgetVersion,
}: Record<string, any> & { load: () => MemoryState }) {
  let noMemoryCache = null
  const isOwner = (qq) =>
    Boolean(ownerId(getConfig())) && String(qq) === String(ownerId(getConfig()))

  function remembers(qq, state = null) {
    if (!qq || isOwner(qq)) return true
    let noMemory
    if (state) noMemory = state.profiles?.[String(qq)]?.noMemory === true
    else {
      if (!noMemoryCache) {
        const s = load()
        noMemoryCache = new Set(
          Object.entries<Record<string, any>>(s.profiles || {})
            .filter(([, p]) => p?.noMemory === true)
            .map(([id]) => id),
        )
      }
      noMemory = noMemoryCache.has(String(qq))
    }
    return !noMemory && !blocked?.(String(qq))
  }
  function rememberedItem(item, state = null) {
    return !isSecretMemory(item) && allowedPerson(item, state)
  }
  function allowedPerson(item, state = null) {
    return (
      remembers(item.about, state) &&
      (!isPrivateRoom(String(item.chatId || '')) || remembers(roomId(item.chatId), state))
    )
  }
  function rememberedRow(row, state = null) {
    const interaction = Array.isArray(row.interaction) ? row.interaction : []
    return (
      rememberedItem(row, state) &&
      (row.who === 'bot'
        ? interaction.every((qq) => remembers(qq, state))
        : remembers(row.uid, state))
    )
  }

  let historyCache = null
  function socialHistory() {
    const revision = hub?.chatLogRevision?.()
    if (
      revision !== undefined &&
      historyCache?.revision === revision &&
      historyCache.version === currentForgetVersion()
    )
      return historyCache.people
    const people = new Map()
    const ensure = (qq) => {
      if (!people.has(qq))
        people.set(qq, {
          at: 0,
          name: '',
          platforms: new Set(),
          rooms: new Set(),
          groups: new Set(),
          interactions: 0,
          lastInteraction: 0,
        })
      return people.get(qq)
    }
    for (const day of hub?.chatLogDays?.() || [])
      for (const row of hub?.chatLogOf?.(day) || []) {
        if (
          !row ||
          row.kind === 'seen' ||
          row.forgottenAt ||
          String(row.text || '').startsWith('【系统')
        )
          continue
        const room = roomOf(row.chatId)
        const privateId = room?.kind === 'private' ? room.id : ''
        const uid = String(row.uid || privateId || '')
        const at = Number(row.t) || 0
        if (row.who !== 'bot' && uid) {
          const p = ensure(uid)
          if (room) p.platforms.add(room.platform)
          if (at >= p.at && row.who) p.name = row.who
          p.at = Math.max(p.at, at)
          if (isSharedRoom(String(row.chatId || ''))) {
            p.groups.add(roomId(row.chatId))
            p.rooms.add(row.chatId)
          }
        }
        const ids = new Set([
          ...(Array.isArray(row.interaction) ? row.interaction.map(String) : []),
          ...(privateId ? [privateId] : []),
        ])
        for (const qq of ids) {
          if (!isChatId(qq)) continue
          const p = ensure(qq)
          p.interactions++
          p.lastInteraction = Math.max(p.lastInteraction, at)
        }
      }
    historyCache = { revision, version: currentForgetVersion(), people }
    return people
  }
  function isAcquainted(qq) {
    const id = String(qq || '')
    return Boolean(
      id &&
        (isOwner(id) ||
          getConfig().inboundAccess?.privateUsers?.some((rule) => rule.id === id) ||
          (getConfig().speakUp?.allow || []).map(String).includes(id) ||
          hub?.isFriend?.(id) ||
          socialHistory().get(id)?.interactions),
    )
  }
  function canProfile(qq) {
    return remembers(qq) && (getConfig().memory.profileOnlyAcquainted === false || isAcquainted(qq))
  }
  const rememberedKey = (key) =>
    key === 'self' || isSharedRoom(key) || (isPrivateRoom(key) && remembers(roomId(key)))
  const profileKey = (key) =>
    key === 'self' || isSharedRoom(key) || (isPrivateRoom(key) && canProfile(roomId(key)))
  function relationPeople(r, state = load()) {
    return [
      ...new Set<string>(
        [
          r.subjQq,
          r.objQq,
          ...Object.entries<Record<string, any>>(state.profiles || {})
            .filter(([qq, p]) => relationHas(r, qq, [p.name, p.alias].filter(Boolean)))
            .map(([qq]) => qq),
        ]
          .filter(Boolean)
          .map(String),
      ),
    ]
  }
  const rememberedRelation = (r, state = load()) =>
    relationPeople(r, state).every((qq) => remembers(qq, state))

  return {
    remembers, rememberedItem, isOwner, canProfile, allowedPerson, rememberedKey, profileKey,
    socialHistory, rememberedRelation, rememberedRow, relationPeople, isAcquainted,
    clearNoMemoryCache() { noMemoryCache = null },
  }
}
