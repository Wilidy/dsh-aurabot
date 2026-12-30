import { isSecretMemory } from '../../../../src/core/store/memory-visibility.ts'
import { isSharedRoom } from '../../../../src/core/bot/room.ts'
import { randomUUID } from 'node:crypto'
import { isFactTier, isPermanentTier, strongerTier } from './query/rules.ts'
import type { MemoryInput, MemoryItem, MemoryState } from '../../../../src/types/memory.ts'
import {
  RELATED_MIN_SCORE, RELATED_LIMIT, validFromOf, validUntilOf, isCurrent, FOLLOW_UP_DELAYS,
  followUpPerson, parseFollowUpAt, parseValidityDate, seenMeta, conflicting, sameFact, buildIndex,
  search, saidTime,
} from './query/query.ts'

export function createMemoryEntries({
  getConfig, canProfile, dislikes, load, save, log, rememberedItem, allowedPerson,
}: Record<string, any> & { load: () => MemoryState }) {
  function setFollowUp(item, value, previous = item.followUp, reference = saidTime(item)) {
    if (value === null) {
      delete item.followUp
      return
    }
    const cfg = getConfig()
    if (
      value === undefined ||
      !canProfile(item.about) ||
      !cfg.memory.enabled ||
      cfg.memory.followUp === false ||
      !followUpPerson(item, cfg)
    )
      return
    const question = typeof value?.question === 'string' ? value.question.trim().slice(0, 120) : ''
    if (!question) return
    item.followUp = previous
      ? { ...previous, question }
      : { at: parseFollowUpAt(value.at, reference), tries: 0, question }
  }

  function dueFollowUps(qq, now = Date.now()) {
    const cfg = getConfig()
    if (!cfg.memory.enabled || cfg.memory.followUp === false || !canProfile(qq) || dislikes(qq))
      return []
    return load()
      .items.filter(
        (m) =>
          String(m.about) === String(qq) &&
          !isSecretMemory(m) &&
          followUpPerson(m, cfg) &&
          isCurrent(m, now) &&
          Number.isFinite(m.followUp?.at) &&
          m.followUp.at <= now &&
          Number.isInteger(m.followUp.tries) &&
          m.followUp.tries >= 0 &&
          m.followUp.tries < 3 &&
          typeof m.followUp.question === 'string' &&
          m.followUp.question.trim(),
      )
      .sort((a, b) => a.followUp.at - b.followUp.at || a.id.localeCompare(b.id))
  }

  const dueFollowUp = (qq, now = Date.now()) => dueFollowUps(qq, now)[0] || null

  function markFollowUpAsked(id, now = Date.now()) {
    const s = load()
    const m = s.items.find((m) => m.id === id)

    if (!m || !dueFollowUps(m.about, now).some((m) => m.id === id)) return false
    const tries = m.followUp.tries + 1
    if (tries >= 3) delete m.followUp
    else m.followUp = { ...m.followUp, tries, at: now + FOLLOW_UP_DELAYS[tries - 1] * 86400_000 }
    s.rev = (s.rev || 0) + 1
    save(s)
    return true
  }

  function add({
    text,
    selfId,
    personaId,
    about = '',
    aboutName = '',
    tags = [],
    importance = 0.5,
    source = 'tool',
    chatId = '',
    saidAt = 0,
    speaker = '',
    status = '',
    scope = '',
    tier,
    validFrom,
    validUntil,
    kind,
    meta,
    followUp,
    guard = null,
    acquaintedOnly = false,
  }: MemoryInput) {
    if (getConfig().memory?.enabled === false) return { ok: false, message: '当前机器人的记忆已关闭' }
    if (getConfig().debug) {
      log.info(`[调试] 不写记忆：${String(text || '').slice(0, 120)}`)
      return { ok: true, debug: true, message: '调试模式：不写记忆' }
    }
    if (kind === 'seen' && source === 'event') {
      meta = seenMeta(meta)
      about = ''
      aboutName = ''
      speaker = ''
      scope = ''
    }
    if (!rememberedItem({ about, chatId })) return { ok: false, message: '已设置不再记住这个人' }
    if (acquaintedOnly && !canProfile(about))
      return { ok: false, message: '还没有和这个人直接互动，暂不建立人物记忆' }
    const t = String(text || (kind === 'seen' ? meta?.title : '') || '')
      .trim()
      .slice(0, 200)
    if (!t) return { ok: false, message: '内容是空的' }
    if (scope === 'group' && (!isSharedRoom(String(chatId)) || about))
      return { ok: false, message: '群公共记忆必须属于一个群' }
    const s = load()
    const spokenAt = Number(saidAt) || Date.now()
    const start = parseValidityDate(validFrom, spokenAt)
    const from = start ?? spokenAt
    const end = parseValidityDate(validUntil, spokenAt)

    const dup = s.items.find(
      (m) =>
        (m.source === 'owner-binding') === (source === 'owner-binding') &&
        isCurrent(m) &&
        (end ?? Infinity) > (validFromOf(m) || 0) &&
        (validUntilOf(m) ?? Infinity) > from &&
        (m.kind || '') === (kind || '') &&
        (kind !== 'seen' ||
          (m.meta?.platform === meta?.platform &&
            m.meta?.id === meta?.id &&
            m.meta?.url === meta?.url &&
            m.meta?.title === meta?.title)) &&
        String(m.about || '') === String(about || '') &&
        (m.scope === 'group') === (scope === 'group') &&
        String(m.chatId || '') === String(chatId || '') &&
        (source !== 'said' || m.source === 'said') &&
        (m.status || 'fact') === (status || 'fact') &&
        sameFact(m.text, t),
    )
    if (dup) {
      if (dup.manualLock || (guard && !guard(dup))) return { ok: false, message: '已有记忆受到保护' }
      const replace =
        t.length >= dup.text.length &&
        (!(speaker && dup.speaker && speaker !== dup.speaker) || t === dup.text)
      dup.text = replace ? t : dup.text
      if (replace && speaker) dup.speaker = String(speaker)
      if (replace && status) dup.status = status
      dup.at = Date.now()
      if (start !== undefined) dup.validFrom = start
      if (end !== undefined) dup.validUntil = end

      for (const other of s.items)
        if (other.related) other.related = other.related.filter((id) => id !== dup.id)
      delete dup.related
      linkRelated(s, dup)
      dup.importance = Math.max(Number(dup.importance) || 0, Number(importance) || 0)

      if (isFactTier(tier)) dup.tier = strongerTier(dup.tier, tier, getConfig().memory.tierDays)
      if (
        followUp === null ||
        followUpPerson({ about, speaker, chatId, scope, kind, status, tier }, getConfig())
      )
        setFollowUp(dup, followUp, dup.followUp, spokenAt)
      if (dup.followUp && !followUpPerson(dup, getConfig())) delete dup.followUp
      s.rev = (s.rev || 0) + 1
      save(s)
      return { ok: true, message: '✓', updated: dup.id }
    }
    const item: MemoryItem = {
      id: randomUUID().slice(0, 8),
      text: t,
      about: String(about || ''),
      aboutName: String(aboutName || ''),
      tags: (tags || []).slice(0, 5),
      importance: Math.max(0, Math.min(1, Number(importance) || 0.5)),
      source,
      chatId,
      at: Date.now(),
      saidAt: spokenAt,
      hits: 0,
    }
    if (scope === 'group' && selfId) Object.assign(item, { selfId, personaId })
    item.validFrom = from
    if (end !== undefined) item.validUntil = end
    if (kind === 'seen' && source === 'event') {
      item.kind = 'seen'
      item.meta = meta
    }
    if (speaker && kind !== 'seen') item.speaker = String(speaker)
    if (status) item.status = status
    if (isFactTier(tier)) item.tier = tier
    if (scope === 'group' && isSharedRoom(String(chatId))) item.scope = 'group'
    setFollowUp(item, followUp, undefined, spokenAt)
    s.items.push(item)
    linkRelated(s, item)
    const defaults = { auto: 2000, event: 600, diary: 400 }
    if (Object.hasOwn(defaults, source)) {
      const configured = getConfig().memory.capacity?.[source]
      const limit =
        Number.isFinite(Number(configured)) && configured != null
          ? Math.max(0, Math.floor(Number(configured)))
          : defaults[source]
      const same = s.items
        .filter((m) => m.source === source)
        .sort(
          (a, b) =>
            (Number(a.importance) || 0) - (Number(b.importance) || 0) || (a.at || 0) - (b.at || 0),
        )

      const discard = new Set(
        same
          .filter((m) => !m.manualLock && !isFactTier(m.tier) && !isPermanentTier(m.tier))
          .slice(0, Math.max(0, same.length - limit)),
      )
      if (discard.size) s.items = s.items.filter((m) => !discard.has(m))
    }
    save(s)
    return s.items.includes(item)
      ? { ok: true, message: '✓', id: item.id }
      : { ok: false, message: '这个来源的记忆已满' }
  }

  function linkRelated(s, item) {
    if (
      !isCurrent(item) ||
      item.kind === 'seen' ||
      item.source === 'event' ||
      item.source === 'diary'
    )
      return
    const candidates = s.items.filter(
      (m) =>
        m.id !== item.id &&
        isCurrent(m) &&
        m.kind !== 'seen' &&
        m.source !== 'event' &&
        m.source !== 'diary' &&
        String(m.about || '') === String(item.about || '') &&
        String(m.chatId || '') === String(item.chatId || '') &&
        (m.scope || '') === (item.scope || '') &&
        (m.status || 'fact') === (item.status || 'fact'),
    )
    for (const { it } of search(buildIndex(candidates), item.text, {
      about: item.about,
      limit: RELATED_LIMIT,
      minScore: RELATED_MIN_SCORE,
      includeGroup: true,
      related: false,
      period: null,
    })) {
      if (sameFact(it.text, item.text) || conflicting(it.text, item.text)) continue
      if ((item.related || []).length >= RELATED_LIMIT) break
      if ((it.related || []).length >= RELATED_LIMIT || item.related?.includes(it.id)) continue
      item.related = [...(item.related || []), it.id]
      it.related = [...(it.related || []), item.id]
    }
  }

  function addEvent({
    text,
    about = '',
    aboutName = '',
    tags = [],
    importance = 0.45,
    kind,
    meta,
    saidAt,
    chatId = '',
  }) {
    return add({
      text,
      about,
      aboutName,
      tags: ['经历', ...tags],
      importance,
      source: 'event',
      kind: kind === 'seen' ? 'seen' : undefined,
      meta,
      saidAt,
      chatId,
    })
  }

  function recentEvents(hours = 24, limit = 4, state = load(), accountRoom = '') {
    const since = Date.now() - hours * 3600_000

    return state.items
      .filter(
        (m) =>
          (!accountRoom || m.chatId === accountRoom) &&
          rememberedItem(m, state) &&
          isCurrent(m) &&
          (m.source === 'event' || m.source === 'diary') &&
          m.at >= since,
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
  }

  function update(id, patch, editingSheet = false) {
    const s = load()
    const m = s.items.find((x) => x.id === id)
    if (!m) return { ok: false, message: '没有这条' }
    if (m.workAgreement && !editingSheet) return { ok: false, message: '请在长期记忆中修改工作约定' }
    if (!allowedPerson({ ...m, ...patch })) return { ok: false, message: '已设置不再记住这个人' }
    if (m.scope === 'group' && (patch.about || patch.aboutName))
      return { ok: false, message: '群公共记忆不能指定个人' }
    if (m.kind === 'seen' && (patch.about || patch.aboutName))
      return { ok: false, message: '看过的内容不能指定个人' }
    if (Object.hasOwn(patch, 'tier') && !isFactTier(patch.tier))
      return { ok: false, message: '档位不对' }
    if (Object.hasOwn(patch, 'tier') && m.tier === 'core')
      return { ok: false, message: '长期印象不使用事实档位' }
    if (Object.hasOwn(patch, 'tier') && (m.kind === 'seen' || m.kind === 'gist'))
      return { ok: false, message: '这类记忆不使用事实档位' }
    if (patch.text !== undefined) {
      if (typeof patch.text !== 'string' || !patch.text.trim())
        return { ok: false, message: '记忆内容不能为空' }
      if (patch.text !== m.text) {
        m.history = [...(m.history || []), { text: m.text, at: m.editedAt || saidTime(m) }].slice(-3)
        m.manualLock = true
      }
    }
    const priorAbout = m.about
    m.editedAt = Date.now()
    if (Object.hasOwn(patch, 'tier')) m.tier = patch.tier

    if (patch.followUp === null) delete m.followUp
    for (const k of ['text', 'about', 'aboutName', 'tags', 'importance'])
      if (patch[k] !== undefined) m[k] = patch[k]
    if (m.followUp && !followUpPerson(m, getConfig())) delete m.followUp
    for (const key of ['validFrom', 'validUntil'])
      if (Object.hasOwn(patch, key)) {
        const value = parseValidityDate(patch[key], saidTime(m))
        if (value === undefined) delete m[key]
        else m[key] = value
      }
    if (patch.text !== undefined || patch.about !== undefined) {
      for (const other of s.items)
        if (other.related) other.related = other.related.filter((id) => id !== m.id)
      delete m.related
      linkRelated(s, m)
      if (s.assoc) delete s.assoc[m.id]
      if (priorAbout && priorAbout !== m.about) invalidateProfile(s, priorAbout)
    }
    if (
      m.about &&
      m.scope !== 'group' &&
      ['text', 'about', 'validFrom', 'validUntil'].some((key) => Object.hasOwn(patch, key))
    ) {
      s.dirtyProfiles = { ...(s.dirtyProfiles || {}), [String(m.about)]: true }
      invalidateProfile(s, m.about)
    }
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true, item: m }
  }

  function invalidateProfile(s, qq) {
    const id = String(qq)
    const p = s.profiles?.[id]
    if (!p) return
    const hasAffinity =
      typeof p.affinity === 'number' ||
      (Array.isArray(p.affinityEvents) && p.affinityEvents.length > 0)
    const manual = (p.ownerFields || []).filter((key) => typeof p[key] === 'string' && p[key])
    if (manual.length || Array.isArray(p.tags) || p.tagsBy || p.noMemory || hasAffinity) {
      s.profiles[id] = {
        ...(manual.length ? { ownerFields: manual, ...Object.fromEntries(manual.map((key) => [key, p[key]])) } : {}),
        tags: p.tags || [],
        ...(p.tagsBy ? { tagsBy: p.tagsBy } : {}),
        ...(p.noMemory ? { noMemory: true } : {}),
        ...(typeof p.affinity === 'number' ? { affinity: p.affinity } : {}),
        ...(Array.isArray(p.affinityEvents) && p.affinityEvents.length
          ? { affinityEvents: p.affinityEvents }
          : {}),
      }
    } else delete s.profiles[id]
  }

  function revise(
    id,
    text,
    importance,
    saidAt = 0,
    speaker = '',
    status = '',
    tier,
    validity = {},
    followUp,
  ) {
    const s = load()
    const m = s.items.find((x) => x.id === id)
    const t = String(text || '')
      .trim()
      .slice(0, 200)
    if (!m || m.manualLock || !t) return false
    m.history = [...(m.history || []), { text: m.text, at: saidTime(m) }].slice(-3)
    m.validFrom ??= validFromOf(m)
    m.text = t
    m.at = Date.now()
    m.saidAt = Number(saidAt) || m.at
    for (const key of ['validFrom', 'validUntil'])
      if (validity[key] !== undefined) m[key] = validity[key]
    for (const other of s.items)
      if (other.related) other.related = other.related.filter((id) => id !== m.id)
    delete m.related
    linkRelated(s, m)
    if (speaker) m.speaker = speaker
    if (status) m.status = status
    m.importance = Math.max(Number(m.importance) || 0, Number(importance) || 0)
    if (isFactTier(tier)) m.tier = strongerTier(m.tier, tier, getConfig().memory.tierDays)
    setFollowUp(m, followUp)
    if (m.followUp && !followUpPerson(m, getConfig())) delete m.followUp
    if (m.about && m.scope !== 'group') {
      s.dirtyProfiles = { ...(s.dirtyProfiles || {}), [String(m.about)]: true }
      invalidateProfile(s, m.about)
    }
    s.rev = (s.rev || 0) + 1
    save(s)
    return true
  }

  function invalidate(id, byId = '', until = Date.now()) {
    const s = load()
    const m = s.items.find((x) => x.id === id)
    if (!m || m.manualLock) return false
    m.invalidAt = Date.now()
    m.validUntil = until
    if (m.about && m.scope !== 'group') {
      s.dirtyProfiles = { ...(s.dirtyProfiles || {}), [String(m.about)]: true }
      invalidateProfile(s, m.about)
    }
    if (byId) m.supersededBy = byId
    s.rev = (s.rev || 0) + 1
    save(s)
    return true
  }

  function restore(id) {
    const s = load()
    const m = s.items.find((x) => x.id === id)
    if (!m) return { ok: false, message: '没有这条' }
    delete m.invalidAt
    if (m.validFrom > Date.now()) m.validFrom = Date.now()
    delete m.validUntil
    delete m.supersededBy
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true }
  }

  function remove(id) {
    const s = load()
    const prior = s.items.find((m) => m.id === id)
    s.items = s.items.filter((m) => m.id !== id)
    if (prior?.about) invalidateProfile(s, prior.about)
    s.rev = (s.rev || 0) + 1
    save(s)
    return { ok: true }
  }
  return {
    add, recentEvents, invalidateProfile, update, revise, invalidate, dueFollowUp, markFollowUpAsked,
    addEvent, remove, restore,
  }
}
