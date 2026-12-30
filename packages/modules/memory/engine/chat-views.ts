import { recentGlimpses } from './chat-impression.ts'
import { canReadGroup } from '../../../../src/chat/memory-sharing.ts'
import { targetOfRoom } from '../../../../src/core/bot/room.ts'
import { isOwnerRoom, ownerId } from '../../../../src/core/config/owners.ts'
import { roomId, isSharedRoom } from '../../../../src/core/bot/room.ts'
import type { GistsOptions, RecommendationsOptions, SaveChatOptions, TimelineOptions } from './types.ts'

export function createChatViews(deps: Record<string, any>) {
  const {
    getConfig, load, socialHistory, remembers, hub, insightsOf, styleOf, save, saidTime, memoryPlatforms,
    list, eventText, rememberedRow, rememberedItem, isCurrent, index, memoryVisible, RELATED_LIMIT,
    validityText, search, buildIndex,
  } = deps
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
          channelId: roomId(chatId),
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
    const affinity = Object.hasOwn(patch, 'affinity')
    const sharing = Object.hasOwn(patch, 'shareTopics')
    if (
      (affinity && (!Number.isInteger(patch.affinity) || Math.abs(patch.affinity) > 100)) ||
      (sharing && typeof patch.shareTopics !== 'boolean')
    )
      return { ok: false, message: '群偏好设置无效' }
    if (!clearAll && !toggle && !affinity && !sharing && !fields.some((key) => Object.hasOwn(patch, key)))
      return { ok: false, message: '没有要保存的内容' }
    const s = load()
    s.chats ||= {}
    const chat = { ...s.chats[id] }
    if (affinity) chat.affinity = patch.affinity
    if (sharing) chat.shareTopics = patch.shareTopics
    if (toggle) {
      if (patch.autoUpdate === null) delete chat.autoUpdate
      else chat.autoUpdate = patch.autoUpdate
    }
    if (clearAll) {
      for (const key of fields) chat[key] = ''
      delete chat.glimpses
      delete chat.affinity
      delete chat.visits
      delete chat.shareTopics
      delete s.insights?.[id]
      delete s.styles?.[id]
      delete s.rhythms?.[id]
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
    gists, lookupChat, chats, saveChat, viaOf, timeline, platformStats, recommendations, deleteGist,
  }
}
