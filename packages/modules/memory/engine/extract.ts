import { canUpdateChat } from './chat-impression.ts'
import { disclosedBirthday } from './birthday.ts'
import { isChatId } from '../../../../src/core/bot/id.ts'
import { ownersForRoom } from '../../../../src/core/config/owners.ts'
import { roomId, roomOf, isPrivateRoom, isSharedRoom } from '../../../../src/core/bot/room.ts'
import {
  VIA_NAMES, stamp, parseMemoryCommand, stripMemoryHints, normalizeRelation, ExtractionFormatError,
} from './query/query.ts'
import { createFactExtractor } from './extract-facts.ts'

export function createExtraction(deps: Record<string, any>) {
  const {
    shared, isSelf, load, save, rememberedRow, canProfile, personTags, putRelation,
    reflect, getConfig, hub, log,
  } = deps
  const dayKey = (...args) => deps.dayKey(...args)
  const persist: <T>(apply: () => T) => Promise<T> = deps.persist ?? (async (apply) => apply())
  const flush: () => Promise<boolean> = deps.flush ?? (async () => true)

  const routinePattern = /今日运势|抽卡|打卡|签到|词云|发言龙王|今日龙王|昨日龙王|群日报/
  const routineDays = new Map<string, Map<string, Set<number>>>()
  let routineVersion: unknown
  function routineKey(row) {
    if (!row.uid || !row.t || !row.text || row.kind === 'seen' || row.forgottenAt ||
        row.who === 'bot' || isSelf(row.uid)) return
    const activity = String(row.text).slice(0, 240).match(routinePattern)?.[0]
    if (activity) return JSON.stringify([row.chatId, row.selfId || '', row.uid, activity])
  }
  function routineEvidence(chatId, human, version) {
    if (!isSharedRoom(chatId) || getConfig().memory.chatImpression === false || !hub.chatLogDays) return []
    const candidates = new Map<string, any>()
    for (const row of human) {
      const key = routineKey(row)
      if (key && !candidates.has(key)) candidates.set(key, row)
      if (candidates.size >= 8) break
    }
    if (!candidates.size) return []
    if (routineVersion !== version) {
      routineVersion = version
      routineDays.clear()
    }
    const snapshot = load()
    const days = new Set(hub.chatLogDays())
    const minute = (t) => new Date(t).getHours() * 60 + new Date(t).getMinutes()
    const evidence: { 发言人: string; 主题: string; 本次: string; 此前相近时段出现的日期: string[] }[] = []
    for (const [key, row] of candidates) {
      const dates: string[] = []
      const at = minute(row.t)
      for (let n = 1; n <= 7; n++) {
        const date = new Date(row.t)
        date.setDate(date.getDate() - n)
        const day = dayKey(date)
        if (!days.has(day)) continue
        let index = routineDays.get(day)
        if (!index) {
          index = new Map()
          for (const past of hub.chatLogOf(day)) {
            const token = routineKey(past)
            if (!token || dayKey(new Date(past.t)) !== day || !rememberedRow(past, snapshot)) continue
            if (!index.has(token)) index.set(token, new Set())
            index.get(token).add(minute(past.t))
          }
          routineDays.set(day, index)
          if (routineDays.size > 8) routineDays.delete(routineDays.keys().next().value)
        }
        if ([...(index.get(key) ?? [])].some(m => Math.abs(m - at) <= 30)) dates.push(day)
      }
      if (dates.length >= 2) evidence.push({
        发言人: row.uid, 主题: JSON.parse(key)[3], 本次: stamp(row.t), 此前相近时段出现的日期: dates,
      })
    }
    return evidence
  }
  function saveImpressions(chatId, result, human, recurring: boolean) {
    const cfg = getConfig()
    const owners = new Set(ownersForRoom(getConfig(), chatId))
    const speakers = new Set<string>(human.map((l) => String(l.uid || '')).filter(Boolean))
    const state = load()
    let changed = false
    const touched = new Set<string>()
    for (const line of human) {
      const qq = String(line.uid || (isPrivateRoom(chatId) ? roomId(chatId) : ''))
      const birthday = disclosedBirthday(line.text, line.t)
      if (!birthday || !isChatId(qq) || !canProfile(qq) || line.t <= (hub.memoryResetAt?.(qq) || 0))
        continue
      state.profiles ||= {}
      const old = state.profiles[qq] || {}
      if (old.birthday === birthday || (old.birthdayAt || 0) > line.t) continue
      state.profiles[qq] = {
        ...old,
        name: old.name || line.who || '',
        text: old.text || '',
        birthday,
        birthdayRoom: chatId,
        birthdayAt: line.t,
        at: Date.now(),
      }
      touched.add(qq)
      changed = true
    }
    for (const person of Array.isArray(result.people) ? result.people : []) {
      const qq = String(person?.qq || '')
      if (!isChatId(qq) || !speakers.has(qq) || !canProfile(qq)) continue
      const updates: Record<string, any> = {}
      for (const key of ['alias', 'style', 'persona', 'handle']) {
        const raw = person[key]
        const field = typeof raw === 'string' ? { text: raw, speaker: person.speaker } : raw
        if (!field || typeof field !== 'object') continue

        const author = String(field.speaker || qq)
        const text = typeof field.text === 'string' ? field.text.trim() : ''
        if (!text || !speakers.has(author) || (author !== qq && !owners.has(author))) continue
        const value = text.slice(0, cfg.memory.profileFieldChars ?? 40)
        if (value) updates[key] = value
      }
      state.profiles = state.profiles || {}
      const old = state.profiles[qq] || {}
      for (const key of old.ownerFields || []) delete updates[key]
      const rawLike = person.like
      const like =
        typeof rawLike === 'string' ? { text: rawLike, speaker: person.speaker } : rawLike
      const author = String(like?.speaker || qq)
      if (
        old.tagsBy !== 'owner' &&
        ['喜欢', '讨厌'].includes(like?.text) &&
        speakers.has(author) &&
        (author === qq || owners.has(author)) &&
        !(owners.has(qq) && like.text === '讨厌')
      ) {
        const tags = personTags(qq).filter((tag) => tag !== '喜欢' && tag !== '讨厌')
        if (tags.length < 8) updates.tags = [...tags, like.text]
      }
      if (
        !Object.keys(updates).some(
          (key) => JSON.stringify(old[key]) !== JSON.stringify(updates[key]),
        )
      )
        continue
      touched.add(qq)
      const name = human.find((l) => String(l.uid || '') === qq)?.who || ''
      state.profiles[qq] = {
        ...old,
        ...updates,
        text: old.text || '',
        name: old.name || name,
        at: Date.now(),
      }
      if (state.dirtyProfiles) delete state.dirtyProfiles[qq]
      changed = true
    }
    const names = new Map(
      human.map((l) => [String(l.uid || (isPrivateRoom(chatId) ? roomId(chatId) : '')), l.who]),
    )
    for (const x of (Array.isArray(result.relations) ? result.relations : []).slice(0, 6)) {
      const relation = normalizeRelation(x, { chatId, names, owners })
      if (!relation) continue
      if (putRelation(state, relation)) changed = true
    }
    if (
      canUpdateChat(cfg.memory, state.chats?.[chatId], chatId) &&
      (recurring || (human.length >= 3 && speakers.size >= 2)) &&
      result.chat &&
      typeof result.chat === 'object'
    ) {
      const updates: Record<string, any> = {}
      for (const key of ['vibe', 'topics', 'impression']) {
        if (speakers.size < 2 && key !== 'impression') continue
        const value = typeof result.chat[key] === 'string' ? result.chat[key].trim() : ''
        if (!value) continue
        const next = value.slice(0, cfg.memory.chatImpressionChars ?? 120)
        if (next !== state.chats?.[chatId]?.[key]) updates[key] = next
      }
      if (Object.values(updates).some(Boolean)) {
        state.chats = state.chats || {}
        state.chats[chatId] = {
          vibe: '',
          topics: '',
          impression: '',
          ...(state.chats[chatId] || {}),
          ...updates,
          updatedAt: Date.now(),
        }
        changed = true
      }
    }
    if (changed) {
      state.rev = (state.rev || 0) + 1
      save(state)
    }
    return touched
  }

  const extractFacts = createFactExtractor(deps, { dayKey, persist, routineEvidence, saveImpressions })

  function eligibleLine(chatId, line, state) {
    if (
      line.kind === 'seen' ||
      !line.text ||
      line.forgottenAt ||
      !rememberedRow(line, state) ||
      (isPrivateRoom(chatId) && parseMemoryCommand(line.text)) ||
      String(line.text).startsWith('【系统')
    )
      return ''
    return stripMemoryHints(line.text)
  }

  async function extractLines(chatId, lines, checkpoint, autonomous = false) {
    const snapshot = load()
    const originalChat = snapshot.chats?.[chatId]
    const editRevision = originalChat?.editRevision
    const allowReflection = () => {
      if (!isSharedRoom(chatId)) return true
      const current = load().chats?.[chatId]
      return current?.editRevision === editRevision && canUpdateChat(getConfig().memory, current, chatId)
    }
    const talk = lines.flatMap((line) => {
      const text = eligibleLine(chatId, line, snapshot)
      return text ? [{ ...line, text }] : []
    })
    const human = talk.filter((l) => l.who !== 'bot' && !isSelf(l.uid))
    if (!talk.length || (autonomous && !human.length)) {
      await persist(checkpoint)
      return { ok: true, added: 0, insights: 0 }
    }
    const speakers = new Set<string>(
      human
        .map((l) => String(l.uid || (isPrivateRoom(chatId) ? roomId(chatId) : '')))
        .filter(Boolean),
    )
    const owners = new Set(ownersForRoom(getConfig(), chatId))
    const ownerNames = isSharedRoom(chatId)
      ? human
          .filter((l) => owners.has(String(l.uid || '')))
          .map((l) => String(l.who || ''))
          .filter((name) => name && !owners.has(name))
      : []

    const line = (l) =>
      (l.t ? `[${stamp(l.t)}] ` : '') +
      (l.via ? `[${Object.hasOwn(VIA_NAMES, l.via) ? VIA_NAMES[l.via] : l.via}] ` : '') +
      (l.who === 'bot' ? '我（仅上下文，不是事实来源）' : l.uid ? `${l.who}(${l.uid})` : l.who) +
      '：' +
      l.text
    const times = talk.map((l) => Number(l.t) || 0).filter(Boolean)
    const version = shared.forgetVersion()
    try {
      const n = await extractFacts(
        chatId,
        (human.length ? human : talk).map(line).join('\n'),
        checkpoint,
        times[0] || 0,
        times.at(-1) || 0,
        speakers,
        version,
        ownerNames,
        human,
        autonomous,
      )
      log.info(`从 ${chatId} 里提炼了 ${n} 条新记忆`)
      if (autonomous || !human.length || version !== shared.forgetVersion())
        return { ok: true, added: n, insights: 0 }
      const resetAt = isPrivateRoom(chatId) ? hub.memoryResetAt?.(roomId(chatId)) || 0 : 0
      const reflectedToday = () => {
        const reflected = load().reflectedAt?.[chatId]
        return reflected > resetAt && dayKey(new Date(reflected)) === dayKey()
      }
      if (!allowReflection() || reflectedToday()) return { ok: true, added: n, insights: 0 }
      await persist(() => {
        const state = load()
        if (reflectedToday()) return
        state.reflectedAt = { ...(state.reflectedAt || {}), [chatId]: Date.now() }
        save(state)
      })
      let ins = 0
      try {
        const room = roomOf(chatId)
        const kind = room?.kind
        const id = room?.id ?? ''
        const chat =
          kind === 'private'
            ? {
                kind,
                chatId,
                userId: id,
                nickname: talk.filter((l) => l.who !== 'bot').at(-1)?.who || '',
              }
            : { kind: 'group', chatId, groupId: id, nickname: '' }
        const eligible = talk.filter(
          (l) => l.who === 'bot' || canProfile(l.uid || (kind === 'private' ? id : '')),
        )
        if (allowReflection() && eligible.some((l) => l.who !== 'bot'))
          ins = await reflect(
            chat,
            eligible
              .slice(-120)
              .map((l) => `${l.who === 'bot' ? '我' : l.who}：${l.text}`)
              .join('\n'),
          )
      } catch (error) {
        log.warn('回顾相处经验失败：', error.message)
      }
      await flush()
      return { ok: true, added: n, insights: ins }
    } catch (error) {
      log.warn('提炼记忆失败：', error.message)
      return {
        ok: false,
        formatError: error instanceof ExtractionFormatError,
        message: error.message,
        added: 0,
        insights: 0,
      }
    }
  }

  return { extractLines, eligibleLine }
}
