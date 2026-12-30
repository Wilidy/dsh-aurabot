import { createHash, randomUUID } from 'node:crypto'
import type { MemoryItem, MemoryState } from '../../../../src/types/memory.ts'
import { createMemoryEntries } from './entries.ts'
import { factTiers, isFactTier } from './query/rules.ts'
import { isCurrent, retention, validityText } from './query/query.ts'
import { roomOf, isSharedRoom } from '../../../../src/core/bot/room.ts'

const category = (m: MemoryItem) =>
  m.workAgreement || m.tags?.includes('约定')
    ? 'agreement'
    : m.scope === 'group'
      ? 'group'
      : m.about || m.aboutName
        ? 'person'
        : 'self'

// Recall counts and decay are deliberately excluded. Reading a row must not conflict with editing it.
export function recordVersion(m: MemoryItem) {
  const {
    id,
    text,
    about,
    aboutName,
    tags,
    tier,
    importance,
    chatId,
    scope,
    manualLock,
    validFrom,
    validUntil,
    invalidAt,
    supersededBy,
    editedAt,
    workAgreement,
    source,
    kind,
  } = m
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        text,
        about,
        aboutName,
        tags,
        tier,
        importance,
        chatId,
        scope,
        manualLock,
        validFrom,
        validUntil,
        invalidAt,
        supersededBy,
        editedAt,
        workAgreement,
        source,
        kind,
      ]),
    )
    .digest('hex')
    .slice(0, 24)
}

export function sheetPage<
  T extends { text: string; about?: string; aboutName?: string; tags?: string[]; chatId?: string },
>(rows: T[], query, project: (item: T) => unknown) {
  const q = String(query.q || '')
    .trim()
    .toLowerCase()
  const offset = Number.isSafeInteger(Number(query.offset)) ? Math.max(0, Number(query.offset)) : 0
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.limit) || 40)))
  const filtered = q
    ? rows.filter((m) =>
        [m.text, m.about, m.aboutName, m.chatId, ...(m.tags || [])].some((v) =>
          String(v ?? '')
            .toLowerCase()
            .includes(q),
        ),
      )
    : rows.slice()
  if (['text', 'tags', 'aboutName'].includes(query.sort)) {
    const label = (m: T) =>
      query.sort === 'tags'
        ? (m.tags || []).join('、')
        : query.sort === 'aboutName'
          ? m.aboutName || m.about || roomOf(m.chatId)?.id || ''
          : m.text
    const collator = new Intl.Collator('zh', { numeric: true })
    filtered.sort((a, b) => collator.compare(label(b), label(a)))
  }
  if (query.reverse === '1') filtered.reverse()
  return { ok: true, items: filtered.slice(offset, offset + limit).map(project), total: filtered.length }
}

export function batchOf(input: any) {
  if (!Array.isArray(input) || !input.length || input.length > 200) throw Error('请选择 1 到 200 条记忆')
  const seen = new Set<string>()
  for (const row of input) {
    if (
      !row ||
      typeof row !== 'object' ||
      !['new', 'edit', 'archive', 'restore', 'delete'].includes(row.action)
    )
      throw Error('未知的编辑操作')
    if (row.action === 'new') continue
    if (typeof row.id !== 'string' || seen.has(row.id)) throw Error('记忆编号无效或重复')
    seen.add(row.id)
  }
  return input
}

function fields(input, old?: MemoryItem) {
  const patch: Partial<MemoryItem> = {}
  if (!input || typeof input !== 'object') throw Error('缺少编辑内容')
  for (const field of ['text', 'aboutName', 'about'] as const) {
    if (!Object.hasOwn(input, field)) continue
    if (typeof input[field] !== 'string' || input[field].length > (field === 'text' ? 200 : 160))
      throw Error(field === 'text' ? '记忆内容最多 200 字' : '人物信息过长')
    patch[field] = input[field].trim()
  }
  if ((!old && !patch.text) || patch.text === '') throw Error('记忆内容不能为空')
  if (input.tags !== undefined) {
    if (
      !Array.isArray(input.tags) ||
      input.tags.length > 5 ||
      input.tags.some((t) => typeof t !== 'string' || t.length > 40)
    )
      throw Error('最多 5 个标签，每个不超过 40 字')
    patch.tags = [...new Set<string>(input.tags.map((t) => t.trim()).filter(Boolean))]
  }
  if (input.tier !== undefined) {
    if (!isFactTier(input.tier)) throw Error('未知的保留期限')
    patch.tier = input.tier
  }
  if (input.importance !== undefined) {
    if (!Number.isFinite(input.importance) || input.importance < 0 || input.importance > 1)
      throw Error('重要度须在 0 到 100% 之间')
    patch.importance = input.importance
  }
  if (input.validUntil !== undefined) {
    if (input.validUntil !== null && (!Number.isSafeInteger(input.validUntil) || input.validUntil <= 0))
      throw Error('有效期不正确')
    patch.validUntil = input.validUntil
  }
  if (old?.workAgreement && (patch.about !== undefined || patch.aboutName !== undefined))
    throw Error('工作约定不能转给其他用户')
  if (old?.chatId && patch.about !== undefined && patch.about !== (old.about || ''))
    throw Error('不能改变原会话的用户归属')
  return patch
}

export function createLongTerm(deps) {
  const { load, save, getConfig, rememberedItem } = deps
  function visible(m: MemoryItem, state: MemoryState) {
    return !m.forgottenAt && m.kind !== 'seen' && m.kind !== 'gist' && rememberedItem(m, state)
  }
  // Only manually created facts without a person can be assigned to a known
  // channel. Imported, observed and private histories keep their original scope.
  const groupEditable = (m: MemoryItem) =>
    m.source === 'panel' &&
    !m.about &&
    !m.aboutName &&
    (!m.chatId || m.scope === 'group') &&
    !m.workAgreement &&
    !m.speaker
  function groups(state: MemoryState) {
    const account = deps.sheetAccount
    if (!account?.selfId) return new Map<string, string>()
    const result = new Map<string, string>()
    for (const chatId of new Set([
      ...Object.keys(state.chats || {}),
      ...state.items.filter((m) => m.scope === 'group').map((m) => m.chatId),
    ])) {
      const room = roomOf(chatId)
      if (
        !room ||
        !isSharedRoom(chatId) ||
        room.platform !== account.platform ||
        room.botId !== account.botId
      )
        continue
      const name = deps.hub?.groupNames?.get?.(room.id) || state.chats?.[chatId]?.name
      result.set(chatId, name && name !== room.id ? name + ' · ' + room.id : room.id)
    }
    return result
  }
  function longTermPage(query = {} as any, related?: Set<string>) {
    const state: MemoryState = load()
    const now = Date.now()
    const replacements = query.kind === 'expired'
      ? new Map(state.items.filter((m) => isCurrent(m, now) && visible(m, state)).map((m) => [m.id, m.text]))
      : null
    const rows = state.items.filter(
      (m) =>
        visible(m, state) &&
        (!related || related.has(m.id)) &&
        (query.kind === 'expired'
          ? !isCurrent(m, now)
          : isCurrent(m, now) && (!query.kind || query.kind === 'all' || category(m) === query.kind)),
    )
    const order = (m) => (query.sort === 'importance' ? (m.importance ?? 0.5) : (m.editedAt ?? m.at ?? 0))
    rows.sort((a, b) => order(b) - order(a) || a.id.localeCompare(b.id))
    return {
      ...sheetPage(rows, related ? { ...query, q: '' } : query, (m) => ({
        id: m.id,
        version: recordVersion(m),
        text: m.text,
        aboutName: m.aboutName,
        about: m.about,
        tags: m.tags,
        tier: m.tier,
        importance: m.importance ?? 0.5,
        locked: !!m.manualLock,
        groupRoom: m.scope === 'group' ? m.chatId : '',
        groupEditable: groupEditable(m),
        channel: roomOf(m.chatId)?.id,
        scope: m.scope,
        source: m.source,
        kind: category(m),
        agreement: !!m.workAgreement,
        agreementScope: m.workAgreement?.scope,
        at: m.at,
        editedAt: m.editedAt,
        validUntil: m.validUntil,
        validityText: validityText(m, now),
        supersededText: m.supersededBy ? replacements?.get(m.supersededBy) : undefined,
        strength: retention(m, now, getConfig().memory.retentionBase),
        history: m.history?.slice(-3).map((h) => ({ text: h.text, at: h.at })),
      })),
      groups: [...groups(state)].map(([value, label]) => ({ value, label })),
      tiers: factTiers(getConfig().memory.tierDays),
    }
  }

  // Use one draft and one storage commit. An invalid row discards the whole paste.
  function saveLongTerm(changes) {
    if (!getConfig().memory.enabled || getConfig().debug) throw Error('记忆已关闭或正在调试')
    const state: MemoryState = structuredClone(load())
    const entries = createMemoryEntries({ ...deps, load: () => state, save: () => {} })
    const known = groups(state)
    const ids = new Map(state.items.filter((m) => visible(m, state)).map((m) => [m.id, m]))
    for (const change of batchOf(changes)) {
      const { action, id, patch } = change
      let m = ids.get(id)
      if (action !== 'new' && (!m || recordVersion(m) !== change.version))
        throw Error('记忆已在其他地方改变，请先核对最新内容。本次修改未写入。')
      if (action === 'delete') {
        entries.remove(id)
        continue
      }
      if (action === 'archive') {
        m.invalidAt = Date.now()
        delete m.followUp
        if (m.about) entries.invalidateProfile(state, m.about)
      } else if (action === 'restore') {
        entries.restore(id)
        if (m.about) entries.invalidateProfile(state, m.about)
      } else {
        const input = fields(patch, action === 'new' ? undefined : m)
        if (patch.locked !== undefined && typeof patch.locked !== 'boolean') throw Error('保护状态无效')
        if (patch.groupRoom !== undefined) {
          if (
            !known.has(patch.groupRoom) ||
            input.about ||
            input.aboutName ||
            (action !== 'new' && !groupEditable(m))
          )
            throw Error('只能将手动添加的非个人记忆分配给当前账号已有的群或频道')
          const { selfId, persona } = deps.sheetAccount
          Object.assign(input, { chatId: patch.groupRoom, scope: 'group', selfId, personaId: persona })
          if (action !== 'new') {
            Object.assign(m, { chatId: input.chatId, scope: input.scope, selfId, personaId: persona })
            // Refresh related links in the destination without transferring the old graph.
            input.text ??= m.text
          }
        }
        if (action === 'new') {
          const result = entries.add({ ...input, source: 'panel', guard: () => false })
          if (!result.ok || !result.id) throw Error(result.message || '新增失败，可能已有同样的记忆')
          m = state.items.find((item) => item.id === result.id)
          if (input.importance === 0) m.importance = 0
        } else {
          const result = entries.update(id, input, true)
          if (!result.ok) throw Error(result.message)
        }
        m.manualLock = !!m.workAgreement || patch.locked !== false
      }
      m.editedAt = Date.now()
    }
    state.rev = (state.rev || 0) + 1
    save(state)
    deps.onRevision()
    return { ok: true, count: changes.length }
  }
  // This marker cannot be created by importing, tagging or extracting a conversational fact.
  function workAgreements(room: string, actor: string) {
    if (!actor || !room || !getConfig().memory.enabled || getConfig().debug) return []
    const state: MemoryState = load()
    return state.items
      .filter(
        (m) =>
          m.source === 'work-agreement' &&
          m.workAgreement?.actor === actor &&
          (m.workAgreement.scope === 'persona' || m.chatId === room) &&
          m.about === actor &&
          m.manualLock &&
          isCurrent(m) &&
          visible(m, state),
      )
      .map((m) => ({ id: m.id, rule: m.text, scope: m.workAgreement.scope, until: m.validUntil }))
  }

  function setWorkAgreement(
    room: string,
    actor: string,
    input: { rule?: string; until?: number; revoke?: string; local?: boolean },
  ) {
    const state: MemoryState = structuredClone(load())
    const now = Date.now()
    if (
      !getConfig().memory.enabled ||
      getConfig().debug ||
      !actor ||
      !roomOf(room) ||
      !rememberedItem({ about: actor, chatId: room }, state)
    )
      throw Error('不能为当前发起人保存约定')
    const prior = workAgreements(room, actor)
    let id: string
    if (input.revoke) {
      if (!prior.some((p) => p.id === input.revoke)) throw Error('没有找到本人可撤销的约定')
      id = input.revoke
      const m = state.items.find((m) => m.id === id)
      m.invalidAt = m.editedAt = now
    } else {
      const text = String(input.rule || '').trim()
      if (
        !text ||
        text.length > 200 ||
        (input.until !== undefined && (!Number.isSafeInteger(input.until) || input.until <= now))
      )
        throw Error('请提供明确的约定原文和有效期限')
      const scope = input.local ? 'room' : 'persona'
      const same = prior.find((p) => p.rule === text && p.scope === scope && p.until === input.until)
      if (same) return { ok: true, id: same.id, message: '这条约定已经生效' }
      if (prior.length >= 12) throw Error('当前有效约定较多，请先整理已有约定')
      id = randomUUID().slice(0, 8)
      state.items.push({
        id,
        text,
        chatId: room,
        about: actor,
        speaker: actor,
        manualLock: true,
        tier: 0,
        at: now,
        validFrom: now,
        validUntil: input.until,
        source: 'work-agreement',
        tags: ['约定'],
        workAgreement: { actor, created: now, scope },
      })
    }
    state.rev = (state.rev || 0) + 1
    save(state)
    deps.onRevision()
    return { ok: true, id, message: input.revoke ? '已撤销工作约定' : '工作约定已保存，仅对发起人本人有效' }
  }
  return { longTermPage, saveLongTerm, workAgreements, setWorkAgreement }
}
