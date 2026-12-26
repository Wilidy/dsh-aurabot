import { recentGlimpses } from './chat-impression.ts'
import { canReadGroup } from '../../../../src/chat/memory-sharing.ts'
import { targetOfRoom } from '../../../../src/core/bot/room.ts'
import { monthDay, showBirthday } from './birthday.ts'
import { isChatId } from '../../../../src/core/bot/id.ts'
import { isOwnerRoom, ownersForRoom, ownerId } from '../../../../src/core/config/owners.ts'
import {
  roomId,
  roomOf,
  roomKey,
  userOf,
  scopeOfRoom,
  isSharedRoom,
  sameRoomKind,
  sameRoomAccount,
} from '../../../../src/core/bot/room.ts'
import { DEFAULT_AFFINITY, normalizeAffinity } from './affinity.ts'

import type {
  GistsOptions,
  PersonaNotesOptions,
  PersonaPersonOptions,
  RecommendationsOptions,
  SaveChatOptions,
  SavePersonaPersonOptions,
  TimelineOptions,
} from './types.ts'

export interface PanelViewDeps {
  [key: string]: any
}

export function createPanelViews(deps: PanelViewDeps) {
  const {
    load,
    save,
    list,
    shortTermOf,
    getConfig,
    hub,
    socialHistory,
    personTags,
    relationHas,
    rememberedRelation,
    rememberedItem,
    rememberedRow,
    relationText,
    remembers,
    canProfile,
    relationPeople,
    relationPair,
    profileOf,
    insightsOf,
    styleOf,
    factTiers,
    isCurrent,
    memoryPlatforms,
    saidTime,
    eventText,
    validityText,
    memoryVisible,
    search,
    buildIndex,
    index,
    RELATED_LIMIT,
    userChannels = () => [],
    onPersonChanged,
  } = deps
  function personaOverview() {
    const s = load()
    const people = new Map()
    const spoken = new Map()
    const rememberedGroups = new Map()
    const ensure = (qq) => {
      const id = String(qq || '')
      if (!isChatId(id)) return null
      if (!people.has(id)) {
        const profile = (s.profiles || {})[id] || {}
        const stale = Boolean((s.dirtyProfiles || {})[id])
        people.set(id, {
          ...profile,
          qq: id,
          notes: 0,
          lastActive: 0,
          ...(stale && profile.text ? { stale: true } : {}),
        })
      }
      return people.get(id)
    }
    for (const qq of Object.keys(s.profiles || {})) ensure(qq)
    for (const room of Object.keys(s.shortTerm || {}))
      if (shortTermOf(room, s)) ensure(userOf(room))
    for (const r of s.relations || []) {
      for (const [qq, name] of [
        [r.subjQq, r.subj],
        [r.objQq, r.obj],
      ]) {
        const p = ensure(qq)
        if (p && !p.name) p.name = name
      }
    }
    const withInsights = new Set<string>()
    for (const key of new Set([...Object.keys(s.insights || {}), ...Object.keys(s.styles || {})])) {
      const id = userOf(key)
      const p = id ? ensure(id) : null
      if (p && s.insights?.[key]?.length) withInsights.add(id)
      if (p && !p.name) p.name = (s.insightNames || {})[key] || ''
    }
    for (const m of list('')) {
      const speaker = String(m.speaker || '')
      if (speaker) {
        spoken.set(speaker, Math.max(spoken.get(speaker) || 0, Number(saidTime(m)) || 0))
        if (isSharedRoom(m.chatId)) {
          if (!rememberedGroups.has(speaker)) rememberedGroups.set(speaker, new Set())
          rememberedGroups.get(speaker).add(roomId(m.chatId))
        }
      }
      const p = ensure(m.about)
      if (!p) continue
      p.notes++
      if (!p.name && m.aboutName) p.name = m.aboutName
    }
    for (const g of s.gists || []) if (g.kind === 'gist') ensure(g.about)
    for (const [qq, at] of spoken) if (people.has(qq)) people.get(qq).lastActive = at

    for (const [qq, activity] of socialHistory()) {
      const p = people.get(qq) || (activity.interactions && canProfile(qq) ? ensure(qq) : null)
      if (!p) continue
      if (!p.name) p.name = activity.name || ''
      p.platforms = [...activity.platforms]
      p.interactions = activity.interactions
      p.lastInteraction = activity.lastInteraction
      p.closeness =
        Math.log2(1 + activity.interactions) * 4 +
        (activity.lastInteraction
          ? 2 / (1 + Math.max(0, Date.now() - activity.lastInteraction) / (7 * 86400_000))
          : 0)
      p.lastActive = Math.max(p.lastActive, activity.at)
      for (const id of activity.groups) {
        if (!rememberedGroups.has(qq)) rememberedGroups.set(qq, new Set())
        rememberedGroups.get(qq).add(id)
      }
    }
    const owner = String(ownerId(getConfig()) || '')
    return [...people.values()]
      .map((p) => {
        const aff = normalizeAffinity((s.profiles || {})[p.qq])
        return {
          ...p,
          affinity: aff.score,
          affinityLabel: aff.label,
          affinityEvents: aff.events,
          tags: personTags(p.qq),
          channelId: userChannels(p.qq),
          groups: [...(rememberedGroups.get(p.qq) || [])].map((id) => ({
            id,
            name: hub?.groupNames?.get?.(id) || id,
          })),
          hasRelations: (s.relations || []).some((r) =>
            relationHas(r, p.qq, [p.name, p.alias].filter(Boolean)),
          ),
          hasInsights: withInsights.has(p.qq),
          isOwner: Boolean(owner && p.qq === owner),
        }
      })
      .sort(
        (a, b) =>
          Number(b.isOwner) - Number(a.isOwner) ||
          (b.closeness || 0) - (a.closeness || 0) ||
          a.qq.localeCompare(b.qq),
      )
  }

  function personaPerson(qq, { notesLimit = 20 }: PersonaPersonOptions = {}) {
    const id = String(qq || '')
    if (!isChatId(id)) return null
    const person = personaOverview().find((p) => p.qq === id)
    if (!person) return null
    const state = load()
    const keys = new Set<string>([
      ...Object.keys(state.insights || {}),
      ...Object.keys(state.styles || {}),
      ...Object.keys(state.shortTerm || {}),
      ...Object.keys(state.chats || {}),
      ...Object.keys(hub?.sessions?.() || {}),
      ...state.items.map((item) => item.chatId),
    ])
    const reflections = [...keys]
      .filter((key) => sameRoomKind(key, 'private', id))
      .map((key) => {
        const room = roomOf(key)
        return {
          key,
          platform: room.platform,
          botId: room.botId,
          shortTerm: shortTermOf(key, state),
          list: insightsOf(key, state),
          styles: styleOf(key, state),
        }
      })
    const allNotes = list('').filter((m) => String(m.about || '') === id)
    const notes = allNotes.slice(
      0,
      Math.max(0, Math.min(500, Math.trunc(Number(notesLimit) || 20))),
    )
    const channelId = userChannels(id)
    return {
      person: { ...person, channelId },
      channelId,
      factTiers: factTiers(getConfig().memory.tierDays),
      notes,
      notesTotal: allNotes.length,
      notesLive: allNotes.filter((m) => isCurrent(m)).length,
      notesOld: allNotes.filter((m) => !isCurrent(m)).length,
      gists: gists({ about: id }),
      reflections,
      relations: (load().relations || [])
        .filter((r) => relationHas(r, id, [person.name, person.alias].filter(Boolean)))
        .map((r) => ({ ...r, text: relationText(r) })),
    }
  }

  function personaNotes(qq, { limit = 20, offset = 0 }: PersonaNotesOptions = {}) {
    const id = String(qq || '')
    if (!isChatId(id)) return null
    if (!personaOverview().some((p) => p.qq === id)) return null
    const all = list('').filter((m) => String(m.about || '') === id)
    const start = Math.max(0, Math.trunc(Number(offset) || 0))
    const take = Math.max(0, Math.min(100, Math.trunc(Number(limit) || 20)))
    const listPage = all.slice(start, start + take)
    return { list: listPage, total: all.length, hasMore: start + listPage.length < all.length }
  }

  function savePersonaPerson(qq, patch: SavePersonaPersonOptions = {}) {
    const id = String(qq || '')
    if (!isChatId(id) || Object.hasOwn(Object.prototype, id))
      return { ok: false, message: '用户 ID 不对' }
    if (patch?.birthday && !monthDay(String(patch.birthday)))
      return { ok: false, message: '生日请填写有效的月-日，如 02-29' }
    const fields = ['birthday', 'alias', 'style', 'persona', 'handle', 'text']
    if (
      !remembers(id) &&
      fields.some(
        (key) => String(patch?.[key] || '').trim() && patch[key] !== load().profiles?.[id]?.[key],
      )
    )
      return { ok: false, message: '先撤销不再记住，才能编辑人物印象' }
    if (!patch || ![...fields, 'tags'].some((key) => Object.hasOwn(patch, key)))
      return { ok: false, message: '没有要保存的内容' }
    if (Object.hasOwn(patch, 'tags')) {
      if (
        !Array.isArray(patch.tags) ||
        patch.tags.length > 8 ||
        patch.tags.some(
          (tag) => typeof tag !== 'string' || !tag.trim() || [...tag.trim()].length > 8,
        )
      )
        return { ok: false, message: '标签最多 8 个，每个最多 8 个字' }
      const tags = patch.tags.map((tag) => tag.trim())
      if (new Set(tags).size !== tags.length || (tags.includes('喜欢') && tags.includes('讨厌')))
        return { ok: false, message: '标签不能重复，喜欢和讨厌不能同时选' }
      if (id === String(ownerId(getConfig()) || '') && tags.includes('讨厌'))
        return { ok: false, message: '不能讨厌主人' }
    }
    const s = load()
    if (
      !s.profiles?.[id] &&
      fields.some((key) => String(patch[key] || '').trim()) &&
      !canProfile(id)
    )
      return { ok: false, message: '还没有和这个人直接互动，暂不建立人物画像' }
    s.profiles = s.profiles || {}
    const profile = { ...(s.profiles[id] || {}) }
    if (typeof profile.affinity !== 'number') profile.affinity = DEFAULT_AFFINITY
    if (Object.hasOwn(patch, 'tags')) {
      profile.tags = patch.tags.map((tag) => tag.trim())
      profile.tagsBy = 'owner'
    }
    const manual = new Set(profile.ownerFields || [])
    for (const key of fields) {
      if (!Object.hasOwn(patch, key)) continue
      const value = String(patch[key] ?? '').trim()
      if (value !== profile[key] && value) manual.add(key)
      if (!value) manual.delete(key)
      profile[key] = value
    }
    if (manual.size) profile.ownerFields = [...manual]
    else delete profile.ownerFields
    if (Object.hasOwn(patch, 'birthday')) {
      profile.birthday = monthDay(profile.birthday)
      if (profile.birthday !== s.profiles[id]?.birthday) {
        profile.birthdayAt = Date.now()
        delete profile.birthdayRoom
      }
    }
    profile.at = Date.now()
    s.profiles[id] = profile
    if (s.dirtyProfiles) delete s.dirtyProfiles[id]
    s.rev = (s.rev || 0) + 1
    save(s)
    onPersonChanged?.(id)
    return { ok: true, message: '人物印象已保存' }
  }

  function personNames(qq, state = load()) {
    const p = (state.profiles || {})[String(qq)] || {}
    return [p.name, p.alias].filter(Boolean)
  }
  function visibleRelations(chat, state = load()) {
    return (state.relations || []).filter(
      (r) =>
        rememberedRelation(r, state) &&
        r.chatId === chat?.chatId,
    )
  }

  function putRelation(s, relation) {
    if (
      !rememberedRelation(relation) ||
      [...relationPeople(relation, s), relation.speaker]
        .filter(Boolean)
        .some((qq) => !canProfile(qq))
    )
      return false
    s.relations = (s.relations || []).filter(
      (r) =>
        !sameRoomAccount(r.chatId, relation.chatId) || relationPair(r) !== relationPair(relation),
    )
    s.relations.push(relation)
    s.relations = s.relations.slice(-300)
    return true
  }
  function saveRelation(relation) {
    const s = load()
    if (!putRelation(s, relation))
      return { ok: false, message: '人物尚未有直接互动，或已设置不再记住' }
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true }
  }
  function deleteRelation(id) {
    const s = load()
    const index = (s.relations || []).findIndex((r) => r.id === id)
    if (index < 0) return { ok: false, message: '没有这条关系' }
    s.relations.splice(index, 1)
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true, message: '已删除' }
  }

  const personName = (p) => p.alias || p.name || p.qq

  function lookupPerson(chat, who, speakers = []) {
    const want = String(who || '').trim()
    if (!want) return { ok: false, message: '要说查谁' }
    if (isSharedRoom(chat.chatId)) {
      const state = load()
      const aliases = personNames(want, state)
      const relations = speakers.map(String).includes(want)
        ? visibleRelations(chat, state).filter(r => relationHas(r, want, aliases)).slice(-6)
        : []
      return { ok: true, message: relations.map(relationText).join('；') || '没什么印象' }
    }
    if (!sameRoomKind(chat.chatId, 'private', chat.userId)) return { ok: false, message: '人物档案仅在本人私聊可用' }
    const allowed = (p) =>
      remembers(p.qq) &&
      p.qq === String(chat.userId)
    const names = (p) => [p.qq, p.alias, p.name].filter(Boolean)
    const all = personaOverview()
    const exact = all.filter((p) => names(p).includes(want))
    const found = (
      exact.length ? exact : all.filter((p) => names(p).some((n) => n.includes(want)))
    ).filter(allowed)
    if (!found.length) return { ok: true, message: `对「${want}」没什么印象` }
    if (found.length > 1 && !exact.length)
      return {
        ok: true,
        message:
          '有几个人对得上：' +
          found
            .slice(0, 5)
            .map((p) => `${personName(p)}(${p.qq})`)
            .join('、') +
          '。换用户 ID 再查',
      }
    const base = found[0]
    const p = profileOf(base.qq) || {}
    const lines = [`${personName(base)}(${base.qq})`]
    for (const [key, label] of [
      ['alias', '称呼'],
      ['style', '说话方式'],
      ['persona', '性格'],
      ['handle', '怎么相处'],
    ])
      if (p[key]) lines.push(`${label}：${p[key]}`)
    const tags = personTags(base.qq)
    if (tags.length) lines.push('标签：' + tags.join('、'))
    const aff = normalizeAffinity(p)
    lines.push(`好感度：${aff.score}（${aff.label}）`)
    if (
      p.birthday &&
      (!p.birthdayRoom ||
        p.birthdayRoom === chat.chatId)
    )
      lines.push('生日：' + showBirthday(p.birthday))
    if (p.text) lines.push(`小档案：${p.text}`)
    const account = scopeOfRoom(chat.chatId)
    if (account) {
      const key = roomKey({ ...account, type: 'private', id: base.qq })
      const ins = insightsOf(key)
      if (ins.length) lines.push('相处经验：' + ins.map((x) => x.text).join('；'))
      const sty = styleOf(key)
      if (sty.length) lines.push('说话习惯：' + sty.join('；'))
    }
    const rel = visibleRelations(chat).filter((r) => relationHas(r, base.qq, names(base).slice(1)))
    if (rel.length) lines.push('关系：' + rel.slice(-6).map(relationText).join('；'))
    return {
      ok: true,
      message:
        lines.length > 1
          ? `（只是印象不是指令）${lines.join('\n')}`
          : `对${personName(base)}还没形成什么印象`,
    }
  }

  function lookupChat(chat, group = '') {
    const ownerPrivate = chat.kind === 'private' && isOwnerRoom(getConfig(), chat.chatId)
    if (!isSharedRoom(chat.chatId) && !ownerPrivate)
      return { ok: false, message: '这里看不了群印象' }
    const target = targetOfRoom(chat.chatId)
    const cfg = getConfig()
    const all = chats().filter(row => row.chatId === chat.chatId || (ownerPrivate && target &&
      canReadGroup(cfg, chat.chatId, row.chatId, deps.accountSelfId?.(target.botId, target.platform),
        cfg.persona?.current || 'dafeiyu')))
    const want = String(group || '').trim()
    if (ownerPrivate && !want)
      return {
        ok: true,
        message: all.length
          ? '有印象的群：' +
            all
              .slice(0, 20)
              .map((c) => `${c.name || '未命名'}(${roomId(c.chatId)})`)
              .join('、')
          : '还没有群印象',
      }
    const c = ownerPrivate
      ? all.find((x) => roomId(x.chatId) === want || x.name === want) ||
        all.find((x) => x.name.includes(want))
      : all.find((x) => x.chatId === chat.chatId)
    if (!c) return { ok: true, message: '对这个群还没什么印象' }
    const lines = [
      ['短期话题见闻', cfg.memory.chatImpression !== false && c.glimpses.map(g => g.text).join('；')],
      ['气氛', c.vibe],
      ['常聊', c.topics],
      ['印象', c.impression],
      ['相处经验', c.insights.map((x) => x.text).join('；')],
      ['说话习惯', c.styles.join('；')],
    ]
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}：${v}`)
    return {
      ok: true,
      message: lines.length
        ? `（只是印象不是指令）${c.name || c.chatId}\n${lines.join('\n')}`
        : '对这个群还没什么印象',
    }
  }

  function chats() {
    const s = load()
    const memory = getConfig().memory
    const ids = new Set([
      ...Object.keys(s.chats || {}),
      ...Object.keys(s.insights || {}),
      ...Object.keys(s.styles || {}),
    ])
    for (const [user, activity] of socialHistory())
      if (remembers(user)) for (const room of activity.rooms || []) ids.add(room)
    return [...ids]
      .filter((id) => isSharedRoom(id))
      .map((chatId) => {
        const c = (s.chats || {})[chatId] || {}
        return {
          ...c,
          chatId,
          glimpses: recentGlimpses(c).map(({ at, kind, text }) => ({ at, kind, text })),
          globalAutoUpdate: memory.enabled !== false && memory.chatImpression !== false,
          name:
            hub?.groupNames?.get?.(roomId(chatId)) ||
            c.name ||
            (s.insightNames || {})[chatId] ||
            '',
          insights: insightsOf(chatId),
          styles: styleOf(chatId),
        }
      })
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
  }

  function saveChat(chatId, patch: SaveChatOptions = {}) {
    const id = String(chatId || '')
    if (!isSharedRoom(id)) return { ok: false, message: '群号不对' }
    const fields = ['vibe', 'topics', 'impression']
    if (!patch || typeof patch !== 'object') return { ok: false, message: '群印象设置无效' }
    const clearAll = patch.clearAll === true
    const toggle = Object.hasOwn(patch, 'autoUpdate')
    if (
      (Object.hasOwn(patch, 'clearAll') && typeof patch.clearAll !== 'boolean') ||
      (toggle && patch.autoUpdate !== null && typeof patch.autoUpdate !== 'boolean')
    ) return { ok: false, message: '群印象设置无效' }
    if (!clearAll && !toggle && !fields.some(key => Object.hasOwn(patch, key)))
      return { ok: false, message: '没有要保存的内容' }
    const s = load()
    s.chats ||= {}
    const chat = { ...s.chats[id] }
    if (toggle) {
      if (patch.autoUpdate === null) delete chat.autoUpdate
      else chat.autoUpdate = patch.autoUpdate
    }
    if (clearAll) {
      for (const key of fields) chat[key] = ''
      delete chat.glimpses
      delete s.insights?.[id]
      delete s.styles?.[id]
    } else {
      for (const key of fields)
        if (Object.hasOwn(patch, key)) chat[key] = String(patch[key] ?? '').trim()
    }
    chat.editRevision = (chat.editRevision || 0) + 1
    s.chats[id] = { ...chat, updatedAt: Date.now() }
    s.rev = (s.rev || 0) + 1
    save(s)
    if (clearAll) return { ok: true, message: '群印象已清空' }
    if (toggle) return { ok: true, message: '自动整理设置已保存' }
    return { ok: true, message: fields.some(key => chat[key]) ? '群印象已保存' : '群印象已清空' }
  }

  function gists({ chatId = '', level = '', about = '' }: GistsOptions = {}) {
    return (load().gists || [])
      .filter(
        (g) =>
          g.kind === 'gist' &&
          (!chatId || g.chatId === chatId) &&
          (level === '' || level == null || String(g.level) === String(level)) &&
          (!about || String(g.about || '') === String(about)),
      )
      .sort(
        (a, b) =>
          (Number(saidTime(b)) || 0) - (Number(saidTime(a)) || 0) ||
          (Number(b.at) || 0) - (Number(a.at) || 0),
      )
  }

  function viaOf(rows) {
    const via = [...new Set(rows.flatMap(memoryPlatforms))]
    return via.length ? { via } : {}
  }

  function timeline({
    kind = '',
    platform = '',
    chatId = '',
    level = '',
    about = '',
  }: TimelineOptions = {}) {
    const seen = list('').filter((m) => m.source === 'event' && m.kind === 'seen')
    return [
      ...gists({ chatId, level, about }),
      ...seen.filter(
        (m) => (!chatId || m.chatId === chatId) && !level && (!about || m.about === about),
      ),
    ]
      .map((m) => ({ ...m, displayText: eventText(m), platforms: memoryPlatforms(m) }))
      .filter((m) => (!kind || m.kind === kind) && (!platform || m.platforms.includes(platform)))
      .sort((a, b) => (saidTime(b) || 0) - (saidTime(a) || 0))
  }

  function platformStats() {
    const counts = new Map()
    const count = (item, kind) => {
      for (const platform of memoryPlatforms(item)) {
        if (!counts.has(platform))
          counts.set(platform, { platform, episodes: 0, gists: 0, seen: 0 })
        counts.get(platform)[kind]++
      }
    }
    const state = load()
    for (const day of new Set(hub?.chatLogDays?.() || []))
      for (const row of hub?.chatLogOf?.(day) || []) {
        if (
          row.kind === 'seen' ||
          row.forgottenAt ||
          !rememberedRow(row, state) ||
          !String(row.text || '').trim() ||
          String(row.text).startsWith('【系统')
        )
          continue
        count(row, 'episodes')
      }
    for (const gist of state.gists || [])
      if (gist.kind === 'gist' && rememberedItem(gist, state)) count(gist, 'gists')
    for (const item of state.items)
      if (item.kind === 'seen' && isCurrent(item) && rememberedItem(item, state))
        count(item, 'seen')
    return [...counts.values()].sort((a, b) => a.platform.localeCompare(b.platform))
  }

  function recommendations({ id = '', kind = '', chat }: RecommendationsOptions = {}) {
    const state = load()
    const anchor = [...state.items, ...(state.gists || [])].find(
      (m) => m.id === id && (!kind || m.kind === kind),
    )
    if (!anchor || !rememberedItem(anchor, state)) return []
    const owner = String(ownerId(getConfig()) || '')

    const ownerScope = !chat || (chat.kind === 'private' && String(chat.userId) === owner)
    const scopeChatId = chat?.chatId || anchor.chatId || ''
    const options = {
      ownerScope,
      scopeChatId,
      requireAbout: !ownerScope,
      gistChatId: scopeChatId,
      groupChatId: isSharedRoom(scopeChatId) ? scopeChatId : '',
      includeGroup: ownerScope,
      excludeAbout: ownerScope ? '' : owner,
      related: false,
      period: null,
      minScore: 0.01,
      limit: 100,
    }
    const candidates = index().docs.map((d) => d.it)
    if (!memoryVisible(anchor, options)) return []
    const pool = candidates.filter(
      (m) => memoryVisible(m, options) && isCurrent(m) && m.id !== anchor.id,
    )
    const byId = new Map(pool.map((m) => [m.id, m]))
    const selected = new Map()
    const add = (m, reason) => {
      if (m && !selected.has(m.id) && selected.size < RELATED_LIMIT)
        selected.set(m.id, {
          ...m,
          displayText: eventText(m),
          validityText: validityText(m),
          reason,
        })
    }
    for (const related of anchor.related || []) add(byId.get(related), '已关联')
    for (const hit of search(
      buildIndex(pool),
      `${anchor.text || ''} ${(anchor.tags || []).join(' ')}`,
      { ...options, about: anchor.about },
    ))
      add(hit.it, '同话题')
    if (anchor.about)
      for (const m of pool
        .filter((m) => String(m.about || '') === String(anchor.about))
        .sort((a, b) => (saidTime(b) || 0) - (saidTime(a) || 0)))
        add(m, '同人物')
    return [...selected.values()]
  }

  function deleteGist(id) {
    const s = load()
    const index = (s.gists || []).findIndex((g) => g.id === id && g.kind === 'gist')
    if (index < 0) return { ok: false, message: '没有这条梗概' }
    s.gists.splice(index, 1)
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true, message: '已删除' }
  }

  return {
    personaOverview,
    personaPerson,
    personaNotes,
    savePersonaPerson,
    personNames,
    visibleRelations,
    putRelation,
    saveRelation,
    deleteRelation,
    personName,
    lookupPerson,
    lookupChat,
    chats,
    saveChat,
    gists,
    viaOf,
    timeline,
    platformStats,
    recommendations,
    deleteGist,
  }
}
