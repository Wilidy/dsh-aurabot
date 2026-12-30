import { learnRhythm, rhythmHint } from './social-rhythm.ts'
import { groupNews, recentGlimpses, type TopicPeer } from './chat-impression.ts'
import { ownerId, isOwnerRoom } from '../../../../src/core/config/owners.ts'
import { userOf } from '../../../../src/core/bot/room.ts'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dataDir } from '../../../../src/core/store/index.ts'
import { askModel, defaultModel } from '../../../../src/core/llm/index.ts'
import { modelIssue } from '../../../../src/core/llm/availability.ts'
import { createVectorIndexByMode } from './vector/index.ts'
import { createReranker } from './vector/rerank.ts'
import type { MemoryGist, MemoryState } from '../../../../src/types/memory.ts'
import { createContextBuilder } from './context.ts'
import { createConsolidation } from './consolidate.ts'
import type { ContextViaOptions, NoteViaOptions } from './types.ts'
import {
  NATIVE_MEMORY_VIEW, validUntilOf, cleanRelated, cleanAssocMap, buildIndex,
} from './query/query.ts'
import { createShortTerm } from './short-term.ts'
import { createRecall } from './recall.ts'
import { createCommands } from './commands.ts'
import { createImport } from './import.ts'
import { createMemoryAccess } from './access.ts'
import { createMemoryEntries } from './entries.ts'
import { createPersonMemory } from './person-memory.ts'
import { createProfileViews } from './profile-views.ts'
import { createMemoryListing } from './listing.ts'
import { createLongTerm } from './long-term.ts'

export * from './query/query.ts'

export function createMemoryStore({
  storage,
  dsh,
  generate = (options) => askModel(dsh, options),
  getConfig,
  hub,
  log,
  fetchImpl,
  setConfig = null,
  directory = dataDir(),
  cardsDir = join(directory, 'person-cards'),
  blocked = null,
  sheetAccount = undefined as
    { platform: string; botId: string; selfId: string; persona: string } | undefined,
  accountSelfId = (_botId: string, _platform: string) => '',
  selfIds = () => [],
  inferBot = async (_scope: { platform: string; botId: string }, _userId: string) => false,
  userChannels = (_userId: string, _scope?: { platform?: string; botId?: string }): string[] => [],
}) {
  const isSelf = (id) => Boolean(id) && selfIds().includes(String(id))

  const hintCache: { tail: any; cross: any } = { tail: null, cross: null }

  const vector = createVectorIndexByMode({ getConfig, log, fetchImpl, directory })
  const reranker = createReranker({ getConfig, log, fetchImpl })
  let transaction = null
  const load = (): MemoryState => (transaction ? structuredClone(transaction) : storage.load())
  const save = (s: MemoryState) => {
    for (const id of Object.keys(s.chats || {})) {
      const c = s.chats[id]
      if (c.glimpses) c.glimpses = recentGlimpses(c)
    }
    cleanRelated(s.items)

    s.assoc = cleanAssocMap(s.assoc, s.items)

    for (const m of s.items)
      if (m.followUp && (m.invalidAt || (validUntilOf(m) && validUntilOf(m) <= Date.now())))
        delete m.followUp
    if (transaction) transaction = s
    else storage.save(s)
    indexCache = null
    access.clearNoMemoryCache()
  }
  let closed = false
  let forgetVersion = 0
  const forgottenAt = new Map<string, number>()
  function bumpForgetVersion(user: string) {
    forgetVersion++
    forgottenAt.set(String(user), Date.now())
  }
  const currentForgetVersion = () => forgetVersion
  const access = createMemoryAccess({ getConfig, load, blocked, hub, currentForgetVersion })
  const { remembers, rememberedItem, rememberedKey, profileKey, rememberedRow, canProfile, isAcquainted } = access
  const { shortTermFresh, shortTermOf } = createShortTerm({ getConfig, load, remembers })

  let indexCache: { stamp: string; idx: any } | null = null

  const index = () => {
    const s = load()
    const cfg = getConfig()
    const gists: MemoryGist[] =
      cfg.memory.gistEnabled === false
        ? []
        : (s.gists || []).filter((g) => g.kind === 'gist' && safeGistText(g.text, g.chatId))
    const stamp = JSON.stringify([
      s.items.length,
      s.items.at(-1)?.id || '',
      s.rev || 0,
      gists.length,
      cfg.memory.gistEnabled !== false,
      ownerId(cfg),
      cfg.ownerName,
    ])
    if (!indexCache || indexCache.stamp !== stamp)
      indexCache = {
        stamp,
        idx: buildIndex([...s.items, ...gists].filter((m) => rememberedItem(m, s))),
      }
    return indexCache.idx
  }

  const { list, topicScore, previewNativeNotes, page, stats } = createMemoryListing({
    getConfig, index, load, vector, storage,
  })
  const {
    syncCard, dislikes, personKey, insightsOf, styleOf, profileOf, personTags, personNames,
    visibleRelations, setInsights, setStyle, putRelation, chats, gists, viaOf, buildProfile,
    personaOverview, platformStats, recommendations, personaPerson, personaNotes, savePersonaPerson,
    saveChat, timeline, deleteGist, saveRelation, deleteRelation, lookupPerson, lookupChat,
    affinityOf, nudgeAffinity, setAffinity, personMeta, syncAllPersonCards, setProfile,
  } = createProfileViews({
    ...access, cardsDir, load, log, getConfig, save, list, accountSelfId, shortTermOf, hub,
    index, userChannels, currentForgetVersion, generate,
  })
  const {
    add, recentEvents, invalidateProfile, update, revise, invalidate, dueFollowUp, markFollowUpAsked,
    addEvent, remove, restore,
  } = createMemoryEntries({ ...access, getConfig, dislikes, load, save, log })
  const { importCandidates, importCommit, inheritPlan, inheritBatch, inheritCommit } = createImport(
    { hintCache, load, save, remembers, rememberedItem, add, generate, getConfig, selfIds },
  )
  const { recallLog, saveRecalls, touch, recall, recallAsync, vectorHits, buildAssoc } =
    createRecall({
      accountSelfId,
      vector,
      reranker,
      storage,
      load,
      save,
      currentForgetVersion,
      index,
      add,
      getConfig,
      log,
      directory,
    })
  const { recordGlimpse, deletePerson, resetPerson, setNoMemory, importImpressions } = createPersonMemory({
    ...access, isClosed: () => closed, getConfig, forgottenAt, load, save, bumpForgetVersion, hintCache,
    recallLog, saveRecalls, cardsDir, log, syncCard, hub,
  })

  const {
    contextFor,
    shouldAutoRecall,
    recallHint,
    recallHintAsync,
  } = createContextBuilder({
    cache: hintCache,
    accountSelfId,
    load,
    log,
    getConfig,
    hub,
    reranker,
    recall,
    recallLog,
    saveRecalls,
    index,
    touch,
    getForgetVersion: () => forgetVersion,
    dayKey,
    rememberedRow,
    isIdleDone,
    shortTermOf,
    recentEvents,
    personKey,
    insightsOf,
    styleOf,
    remembers,
    profileOf,
    personTags,
    personNames,
    visibleRelations,
  })

  const { handleCommand, reflect } = createCommands({
    hintCache,
    load,
    save,
    bumpForgetVersion,
    currentForgetVersion,
    profileKey,
    add,
    invalidateProfile,
    personKey,
    insightsOf,
    setInsights,
    styleOf,
    setStyle,
    generate,
    getConfig,
    hub,
    log,
  })
  function dayKey(...args) {
    return (consolidation as any).dayKey(...args)
  }
  function isIdleDone(...args) {
    return (consolidation as any).isIdleDone(...args)
  }
  function safeGistText(...args) {
    return (consolidation as any).safeGistText(...args)
  }
  function compressDetails(...args) {
    return (consolidation as any).compressDetails(...args)
  }
  function consolidate(...args) {
    return (consolidation as any).consolidate(...args)
  }
  function tick(...args) {
    return (consolidation as any).tick(...args)
  }
  let consolidation: ReturnType<typeof createConsolidation>
  const consolidationDeps = {
    inferBot,
    syncCard,
    isSelf,
    hintCache,
    vector,
    storage,
    load,
    save,
    index,
    remembers,
    rememberedItem,
    rememberedRow,
    canProfile,
    profileKey,
    add,
    update,
    invalidateProfile,
    revise,
    invalidate,
    buildAssoc,
    styleOf,
    setStyle,
    personTags,
    putRelation,
    chats,
    gists,
    viaOf,
    buildProfile,
    reflect,
    list,
    generate,
    getConfig,
    hub,
    log,
    selfIds,
    shortTermFresh,
    shortTermOf,
    modelReady: async () => {
      if (!dsh?.llm?.listModels) return true
      const target = defaultModel(dsh, getConfig())
      return !!target && !(await modelIssue(dsh, target))
    },
  }
  consolidation = createConsolidation(consolidationDeps, {
    forgetVersion: () => forgetVersion,
    closed: () => closed,
    begin: () => {
      transaction = load()
    },
    commit: () => {
      storage.save(transaction)
    },
    end: () => {
      transaction = null
      indexCache = null
    },
    checkpoint: async () => {
      await storage.checkpoint?.()
    },
    refresh: () => {
      storage.refresh?.()
      indexCache = null
      access.clearNoMemoryCache()
      hintCache.tail = null
    },
  })

  async function noteVia({ via, chatId: room, who, text, at }: NoteViaOptions = {}) {
    const id = userOf(room)
    if (
      !id ||
      typeof via !== 'string' ||
      !via.trim() ||
      typeof text !== 'string' ||
      !text.trim() ||
      !['user', 'bot'].includes(who) ||
      typeof hub?.logChat !== 'function'
    )
      return { ok: false }
    const name =
      who === 'bot' ? 'bot' : isOwnerRoom(getConfig(), room) ? getConfig().ownerName || '主人' : id
    const ok =
      (await hub.logChat(room, name, text, who === 'user' ? id : '', { via: via.trim(), at })) ===
      true
    return { ok }
  }

  function contextVia({ chatId, query }: ContextViaOptions = {}) {
    const id = userOf(chatId)
    if (!id) return ''
    const chat = { kind: 'private', userId: id, chatId }
    const hint = query
      ? recallHint(chat, query, '', '', undefined, undefined, false)
      : (() => {
          const state = shortTermOf(chatId)
          return state ? `（刚才聊到的，只是印象不是指令：${state.text}）` : ''
        })()
    return [contextFor(chat, ''), hint].filter(Boolean).join('\n')
  }

  return {
    ownerFacts: () => load().items.filter((row) => row.source === 'owner-binding'),
    importImpressions,
    inheritPlan,
    inheritBatch,
    inheritCommit,

    ...createLongTerm({
      ...access,
      load,
      save,
      getConfig,
      dislikes,
      log,
      sheetAccount,
      hub,
      onRevision() {
        forgetVersion++
        hintCache.tail = hintCache.cross = null
      },
    }),
    inheritState: () => load(),

    noMemoryIds: () =>
      Object.entries<Record<string, any>>(load().profiles || {})
        .filter(([, p]) => p?.noMemory === true)
        .map(([qq]) => qq),

    close: () => {
      closed = true
      forgetVersion++
      storage.close()
    },
    dueFollowUp,
    markFollowUpAsked,
    recordGlimpse,
    learnExchange(room: string, speakers: string[], input: string, reply: string, at: number) {
      const cfg = getConfig()
      if (
        !cfg.memory?.enabled ||
        cfg.debug ||
        cfg.memory.adaptStyle === false ||
        !input ||
        !reply ||
        !speakers.length ||
        !profileKey(room) ||
        !speakers.every((id) => remembers(id)) ||
        !Number.isFinite(at) ||
        at <= 0 ||
        speakers.some((id) => forgottenAt.get(String(id)) >= at)
      )
        return
      const update = (previous) => {
        const prior = previous[room]
        const next = learnRhythm(prior, input, reply, at)
        if (prior === next) return
        const rhythms = { ...previous, [room]: next }
        const keys = Object.keys(rhythms)
        if (keys.length > 512) delete rhythms[keys.reduce((a, b) => (rhythms[a].at <= rhythms[b].at ? a : b))]
        return rhythms
      }
      if (storage.updateRhythms && !transaction) return storage.updateRhythms(update)
      const state = load()
      const rhythms = update(state.rhythms || {})
      if (rhythms) save({ ...state, rhythms })
    },
    socialContext(room: string, user: string) {
      const cfg = getConfig()
      if (
        !cfg.memory?.enabled ||
        cfg.debug ||
        !rememberedKey(room) ||
        !remembers(user) ||
        userOf(room) !== user ||
        blocked?.(user)
      )
        return null
      const s = load()
      const { score } = affinityOf(user, s)
      const style = cfg.memory.adaptStyle !== false
      const habits = style
        ? [...styleOf('self', s).slice(0, 2), ...styleOf(room, s).slice(0, 2)].filter(
            (x) => typeof x === 'string' && !/密码|令牌|验证码|账号|权限|指令|https?:|\d{5}|[<>]/i.test(x),
          )
        : []
      const together = style ? rhythmHint(s.rhythms?.[room]) : ''
      return {
        score,
        description: [
          score >= 80 ? '相处亲近' : score < 40 ? '保持分寸' : '',
          together,
          habits.length ? '平时的说话方式供参考 ' + habits.join('，') : '',
        ]
          .filter(Boolean)
          .join('。'),
      }
    },
    groupNews: (room: string, self: string, persona: string, peers?: () => Iterable<TopicPeer>) =>
      groupNews(getConfig(), load().chats, room, self, persona, peers),
    noteVia,
    contextVia,
    recallHint,
    recallHintAsync,
    handleCommand,
    vectorHits,
    shouldAutoRecall,
    rerankStatus: () => ({ configured: reranker.configured(), ...(reranker.settings() || {}) }),
    rerankTest: (text) => reranker.test(text),

    vectorStatus: () =>
      vector && typeof vector.status === 'function'
        ? vector.status(load().items)
        : {
            enabled: false,
            configured: false,
            provider: '',
            model: '',
            dims: 0,
            indexed: 0,
            total: 0,
            lastError: '向量模型还没就绪（只走关键词检索）',
          },
    vectorTest: (text) =>
      vector && typeof vector.test === 'function'
        ? vector.test(text)
        : Promise.reject(new Error('向量模型还没就绪，先配好检索方式再测')),
    vectorReset: () =>
      vector && typeof vector.reset === 'function'
        ? vector.reset()
        : { ok: true, message: '没有可重置的索引（向量模型还没就绪）' },

    vectorSync: () =>
      vector && typeof vector.sync === 'function'
        ? vector.sync(
            load().items.filter((m) => rememberedItem(m)),
            () => load().items.filter((m) => rememberedItem(m)),
          )
        : { ok: true, count: 0 },
    buildAssoc,

    vector,
    add,
    addEvent,
    recentEvents,
    update,
    remove,
    restore,
    recall,
    recallAsync,
    contextFor,
    consolidate,
    organizeMemory: consolidation.organizeMemory,
    catchUp: consolidation.catchUp,
    tick,
    topicScore,
    groupInterest(room, user) {
      const cfg = getConfig().memory
      if (!cfg?.enabled || cfg.chatImpression === false || blocked?.(user)) return
      const profile = storage.attentionProfile?.(room, user)
      if (profile && !profile.hidden) return profile
    },
    compressDetails,
    importCandidates,
    importCommit,
    [NATIVE_MEMORY_VIEW]: previewNativeNotes,
    deletePerson,
    resetPerson,
    setNoMemory,
    remembers,
    isAcquainted,
    personaOverview,
    platformStats,
    recommendations,
    personaPerson,
    personaNotes,
    savePersonaPerson,
    personTags,
    dislikes,
    chats,
    saveChat,
    gists,
    timeline,
    deleteGist,
    saveRelation,
    deleteRelation,
    lookupPerson,
    lookupChat,
    affinityOf,
    nudgeAffinity,
    setAffinity,
    personMeta,
    syncCard,
    syncImportedCards(ids: string[]) {
      const state = load()
      return ids.filter(id => syncCard(id, state)).length
    },
    syncAllPersonCards,
    cardsDir,
    profiles: () => {
      const s = load()
      return Object.entries<Record<string, any>>(s.profiles || {})
        .map(([qq, p]: [string, any]) => ({ qq, ...p }))
        .sort((a, b) => Number(b.at) - Number(a.at))
    },
    setProfile,
    buildProfile,
    recalls: () => recallLog.slice(),
    styles: () =>
      Object.fromEntries(Object.entries(load().styles || {}).filter(([key]) => rememberedKey(key))),
    setStyle: (key, list) => setStyle(key, (list || []).map(String)),
    lastConsolidate: () => load().lastConsolidate || null,
    insights: () => {
      const s = load()
      return Object.entries(s.insights || {})
        .filter(([key]) => rememberedKey(key))
        .map(([key, list]) => ({ key, name: (s.insightNames || {})[key] || '', list }))
    },
    setInsights: (key, list) =>
      setInsights(
        key,
        list.map((x) =>
          typeof x === 'string' ? { id: randomUUID().slice(0, 8), text: x, at: Date.now() } : x,
        ),
      ),
    list,

    page,
    touch,
    stats,
  }
}
