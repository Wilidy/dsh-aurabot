import { createPersonaLearning } from './social.ts'
import { accountState } from '../../../src/core/module/context/bot-scope.ts'
import { createHash } from 'node:crypto'
import { botDataSegments } from '../../../src/core/module/context/bot-scope.ts'
import { chatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { groupActivity } from './activity.ts'
import { sharingPolicy } from '../../../src/chat/memory-sharing.ts'
import { removeSeededOwnerFacts } from './owner-facts.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import { roomKey, roomOf } from '../../../src/core/bot/room.ts'
import { parseBotKey, resolveBotRef, type BotRef } from '../../../src/core/bot/ref.ts'
import { createSuperAgent } from './super-agent.ts'
import { createExperience } from './experience.ts'
import { roomMemory } from './rooms.ts'
import {
  createMemoryStore, parseMemoryCommand, NATIVE_MEMORY_VIEW,
} from './engine/index.ts'
import { openBotMemories } from './engine/store/store.ts'
import { join } from 'node:path'
import { dataDir, readJson, writeJson } from '../../../src/core/store/index.ts'
import { panelPersonas } from '../../../src/persona/bindings.ts'
import { personaScope, personaNow } from '../../../src/persona/personas.ts'
import { registerGroupMemory, registerMemoryChat } from './memory-chat.ts'
import { registerMemoryRoutes } from './memory-routes.ts'

export { looksLikeRuleMemory } from './engine/index.ts'

type MemoryStore = ReturnType<typeof createMemoryStore>

const replayable = new Set([
  'recordGlimpse',
  'nudgeAffinity',
  'setAffinity',
  'add',
  'addEvent',
  'touch',
  'markFollowUpAsked',
  'saveLongTerm',
  'setWorkAgreement',
  'learnExchange',
])

export const scoped = true
export const name = '记忆'
export const usage = '在这里查看和管理长期记忆，包括人物档案、相处经验和按需整理的内容。'

export const version = '1.0.0'

export const description = '长期记忆：记事、想起、按需整理、小档案和相处经验'

export const tab = 'memory'
export const Config = Schema.object({
  registerCommands: Schema.boolean().default(false).title('注册记忆指令'),
  middlewareEnabled: Schema.boolean().default(true).title('解析私聊中的记忆请求'),
})

export const inject = ['database']

export async function apply(ctx, config) {
  const accountResources = accountState(ctx)
  const defaultBotRef = (): BotRef => {
    const list = ctx.bots?.list?.() || []
    const primary = list.find((b) => !isSandboxBot(b)) || list[0]
    if (primary) return { platform: primary.platform, botId: primary.id }
    const owner = (ctx.root.config.owners || []).find((o) => o?.platform && o?.botId)
    if (owner) return { platform: owner.platform, botId: owner.botId }
    return undefined
  }
  const initialRef = resolveBotRef(defaultBotRef())
  const roots = [{ scope: initialRef ? initialRef.key : '', dir: dataDir() }]
  const repository = await openBotMemories(ctx.database, roots, dataDir('bot-memory-restore.json'))
  const rooms = roomMemory(
    () => ctx.database,
    () => ctx.dataDir('rooms.sqlite'),
    () => ctx.root.config.memory?.enabled !== false,
  )
  ctx.provide('room-memory', rooms)
  ctx.on('dispose', () => rooms.close())
  const sharing = () => sharingPolicy(ctx.root.config, ctx.chat)
  const activity = groupActivity(sharing, (id, platform) => ctx.bots?.get?.(id, platform))
  ctx.on('message-created', session => {
    if (session.isPrivate || !session.userId || !memoryConfig().enabled) return
    activity.record(session.target, session.selfId, session.messageId, session.userId,
      session.elements?.some(el => el.type === 'at' && String(el.attrs.id) === session.selfId),
      session.channelName || session.guildName)
  })
  ctx.on('message-updated', activity.invalidate)
  ctx.on('message-deleted', activity.invalidate)
  ctx.setInterval(activity.sweep, 60_000, '清理群动态统计')
  const supervisor = createSuperAgent(
    () => ctx.database,
    () => ctx.dataDir('group-replies.sqlite'),
    sharing,
  )
  ctx.on('dispose', () => supervisor.close())
  ctx.on('send', (event) => {
    if (!memoryConfig().enabled) return
    activity.record(event.target, event.bot.selfId, event.messageId, '')
    if (personaScope.getStore()) return supervisor.remember(event, personaNow(ctx.root.config))
  })
  ctx.on('message-updated', supervisor.invalidate)
  ctx.on('message-deleted', supervisor.invalidate)
  const registerNativePreview = ctx.nativePreview
  const { chat: hub, server: http } = ctx
  const claimsFile = dataDir('memory-logins.json')
  const claims: Record<string, string> = readJson(claimsFile, {})
  const activeStores = new Map<string, ReturnType<typeof buildStoreEntry>>()
  const fallbackStores = new Map<string, ReturnType<typeof buildStoreEntry>>()
  ctx.on('dispose', () => {
    for (const entry of fallbackStores.values()) entry.store.close()
    fallbackStores.clear()
    activeStores.clear()
  })

  const memoryConfig = () => ctx.root.config.memory || {}

  const blockedFile = dataDir('memory-opt-outs.json')
  const optOuts: Record<string, string[]> = readJson(blockedFile, {})
  function partition(target: ReturnType<typeof resolveBotRef>, override?: string) {
    if (!target) return { botKey: '', persona: '', self: '', suffix: '' }
    const self = ctx.bots?.get?.(target.botId, target.platform)?.selfId || ''
    const base = ctx.root.config.persona?.current || 'dafeiyu'
    const policy = chatPolicy.getStore()
    const account = policy?.account
    const same = account && account.platform === target.platform && account.botId === target.botId
    if (same && account.selfId !== self) throw Error('登录账号已更改，不能继续访问旧会话记忆')
    const persona = override || (same && policy.personaId) || base
    const claim = claims[target.key]
    let pending: string | undefined
    if (self && typeof claim === 'string' && claim.startsWith('["",')) {
      const pair = JSON.parse(claim)
      if (Array.isArray(pair) && typeof pair[1] === 'string') pending = pair[1]
    }
    if (self && (!claim || pending)) {
      const identity = JSON.stringify([self, pending || base])
      writeJson(claimsFile, { ...claims, [target.key]: identity })
      claims[target.key] = identity
    }
    const original = !claims[target.key] || claims[target.key] === JSON.stringify([self, persona])
    const suffix = original ? '' : createHash('sha256').update(JSON.stringify([self, persona])).digest('hex')
    return { botKey: target.key, self, persona, suffix }
  }

  function storageKey(part: ReturnType<typeof partition>) {
    return part.suffix ? part.botKey + ':' + JSON.stringify([part.self, part.persona]) : part.botKey
  }

  function storedScope(key: string, botKey: string) {
    if (key === botKey) return { identity: claims[botKey] }
    if (key.startsWith(botKey + ':')) return { identity: key.slice(botKey.length + 1) }
  }

  function buildStoreEntry(
    directory: string,
    part: ReturnType<typeof partition>,
  ) {
    const key = storageKey(part)
    const storage = repository.open(key)
    if (part.suffix) directory = join(directory, part.suffix)
    const scopedBot = parseBotKey(part.botKey)
    const baseRoot = typeof ctx.dataDir === 'function' ? ctx.dataDir() : directory
    const cardsDir = scopedBot
      ? join(
          baseRoot,
          'person-cards',
          `${scopedBot.platform}-${scopedBot.botId}`.replace(/[^a-zA-Z0-9._-]+/g, '_'),
          part.suffix,
        )
      : join(baseRoot, 'person-cards')

    const account = () => scopedBot
    const accountHub =
      scopedBot && hub
        ? Object.create(hub, {
            chatLogOf: { value: (day) => (hub.chatLogOf?.(day, account()) || []).filter(row =>
              part.self && row.selfId === part.self && row.personaId === part.persona) },
            chatLogDays: { value: () => hub.chatLogDays?.(account()) || [] },
            deleteChatLog: { value: (day) => hub.deleteChatLog(day, account()) },
            forgetChatLog: {
              value: (id, query, room) =>
                hub.forgetChatLog?.(
                  id,
                  query,
                  room || roomKey({ ...scopedBot, type: 'private', id: String(id) }),
                ),
            },
            memoryResetAt: { value: (id) => hub.memoryResetAt?.(id, scopedBot) || 0 },
            resetPersonChat: { value: (id) => hub.resetPersonChat(id, scopedBot) },
          })
        : hub
    const blocked = (id: string) => optOuts[JSON.stringify([part.botKey, part.self])]?.includes(id) || false
    const engine = createMemoryStore({
      storage,
      sheetAccount:
        scopedBot && part.self ? { ...scopedBot, selfId: part.self, persona: part.persona } : undefined,
      blocked,
      dsh: ctx.harness,
      generate: ctx.ask,
      getConfig: () => ({
        ...sharing(),
        persona: { ...ctx.root.config.persona, current: part.persona || ctx.root.config.persona?.current },
        memory: memoryConfig(),
      }),
      hub: accountHub,
      log: ctx.logger,
      fetchImpl: undefined,
      setConfig: ctx.root.update,
      directory,
      cardsDir,
      accountSelfId: (id, platform) => ctx.bots?.get(id, platform)?.selfId || '',
      selfIds: () => (ctx.bots?.list() ?? []).map((bot) => bot.selfId).filter(Boolean),
      inferBot: async (scope, userId) => {
        const identity = ctx.services?.get?.('identity-directory')
        return (await identity?.inferBot?.(scope, userId)) ?? false
      },
      userChannels: (userId: string, scope?: { platform?: string; botId?: string }) => {
        const identity = ctx.services?.get?.('identity-directory')
        if (!identity?.channelsOf) return []
        const targetScope =
          scope?.platform && scope?.botId
            ? { platform: scope.platform, botId: scope.botId }
            : (scopedBot ?? resolveBotRef(defaultBotRef()))
        if (!targetScope?.platform || !targetScope?.botId) return []
        return identity.channelsOf({
          platform: targetScope.platform,
          botId: targetScope.botId,
          id: String(userId || ''),
        })
      },
    })
    const store = new Proxy(engine, {
      get(target, key) {
        const method = target[key]
        if (typeof method !== 'function') return method
        return (...args) => {
          const invoke = replayable.has(String(key)) ? storage.write : storage.run
          const result = invoke(() => method(...args))
          if (result instanceof Promise)
            result.catch((error) => ctx.logger.warn('记忆操作失败', String(key), error?.message))
          return result
        }
      },
    }) as MemoryStore
    const topicPeer =
      scopedBot && part.self && !isSandboxBot(scopedBot)
        ? {
            ...scopedBot,
            self: part.self,
            persona: part.persona,
            login: () => ctx.bots?.get?.(scopedBot.botId, scopedBot.platform)?.selfId || '',
            topics: () => storage.sharedTopics(blocked),
          }
        : undefined
    const entry = { store, dir: directory, scopeKey: key, botKey: part.botKey, self: part.self, topicPeer }
    activeStores.set(key, entry)
    return entry
  }

  function storeEntryFor(bot?: BotRef, persona?: string): { store: MemoryStore; dir: string } {
    if (!ctx.scope.isActive) throw new Error('记忆模块已关闭')
    const target = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
    const part = partition(target, persona)
    if (target && accountResources) {
      return accountResources.forBot(
        target,
        (scope) => {
          const key = storageKey(part)
          const cached = fallbackStores.get(key)
          if (cached) {
            fallbackStores.delete(key)
            return cached
          }
          return buildStoreEntry(scope.dataDir(), part)
        },
        {
          key: 'memory-store:' + JSON.stringify([part.self, part.persona]),
          dispose: (entry) => {
            if (activeStores.get(entry.scopeKey) === entry) activeStores.delete(entry.scopeKey)
            entry.store.close()
          },
        },
      )
    }
    const scopeKey = storageKey(part)
    let entry = fallbackStores.get(scopeKey)
    if (!entry) {
      const dir = target
        ? typeof ctx.dataDir === 'function'
          ? ctx.dataDir('bots', target.platform, target.botId)
          : dataDir()
        : dataDir()
      entry = buildStoreEntry(dir, part)
      fallbackStores.set(scopeKey, entry)
    }
    return entry
  }
  const storeFor = (bot?: BotRef): MemoryStore => storeEntryFor(bot).store
  // 首次接入前，预留导入人格。首次登录后仅这个人格继承原分区。
  function forImport(bot: BotRef, persona: string) {
    const target = resolveBotRef(bot)
    if (!target || !persona || !ctx.scope.isActive) throw Error('导入目标不可用')
    if (!ctx.bots?.get?.(target.botId, target.platform)?.selfId) {
      const pending = JSON.stringify(['', persona])
      if (claims[target.key] && claims[target.key] !== pending)
        throw Error('请先登录目标账号再导入记忆')
      if (!claims[target.key]) {
        writeJson(claimsFile, { ...claims, [target.key]: pending })
        claims[target.key] = pending
      }
    }
    return storeEntryFor(bot, persona).store
  }
  function news(room: string, self: string, persona: string) {
    const bot = roomOf(room)
    if (!bot || !self || !memoryConfig().enabled ||
        ctx.bots?.get(bot.botId, bot.platform)?.selfId !== self ||
        partition(resolveBotRef(room)).persona !== persona) return ''
    return storeFor(room).groupNews(room, self, persona, function* () {
      for (const { topicPeer } of activeStores.values()) if (topicPeer) yield topicPeer
    })
  }
  const experience = createExperience(
    () => ctx.database,
    sharing,
    (id, platform) => ctx.bots?.get?.(id, platform)?.selfId || '',
    (room, persona, actor) => storeEntryFor(room, persona).store.remembers(actor),
  )
  ctx.on('dispose', () => experience.close())
  registerGroupMemory(ctx, { memoryConfig, news, activity, storeFor })
  const botFromReq = (req, body?: Record<string, any>): BotRef => {
    const q = http?.query?.(req) || {}
    const platform = String(q.platform || body?.platform || '').trim()
    const botId = String(q.botId || body?.botId || '').trim()
    if (platform && botId) return { platform, botId }
    return undefined
  }
  const panelStore = (bot?: BotRef) => {
    const ref = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
    return storeEntryFor(ref, panelPersonas(ctx).get(ref?.key)).store
  }
  const listBots = () => {
    const byAccount = panelPersonas(ctx)
    const seen = new Map<string, { platform: string; botId: string }>()
    for (const bot of ctx.bots?.list?.() || []) {
      const ref = resolveBotRef(bot)
      if (ref) seen.set(ref.key, { platform: ref.platform, botId: ref.botId })
    }
    if (accountResources) {
      for (const scope of accountResources.botScopes()) {
        const ref = resolveBotRef(scope)
        if (ref && ref.platform !== '_default') seen.set(ref.key, ref)
      }
    }
    for (const key of repository.scopes()) {
      if (seen.has(key) || parseBotKey(key)?.botId.split('@')[0] === 'adapter-onebot-notrainmeow') continue
      const parsed = parseBotKey(key)
      if (parsed && parsed.platform !== '_default') seen.set(key, parsed)
    }
    return [...seen.entries()].map(([key, { platform, botId }]) => ({
      key,
      platform,
      botId,
      isDefault: resolveBotRef(defaultBotRef())?.key === key,
      stats: storeEntryFor({ platform, botId }, byAccount.get(key)).store.stats(),
    }))
  }

  function loginStores(bot?: BotRef) {
    const ref = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
    const primary = storeFor(bot)
    if (!ref) return [primary]
    const { self } = partition(ref)
    const stores = new Set([primary])
    for (const key of new Set([...repository.scopes(), ...activeStores.keys()])) {
      const saved = storedScope(key, ref.key)
      if (!saved?.identity) continue
      let pair: unknown
      try { pair = JSON.parse(saved.identity) } catch { continue }
      if (!Array.isArray(pair) || pair.length !== 2 || pair[0] !== self || typeof pair[1] !== 'string') continue
      const part = partition(ref, pair[1])
      if (storageKey(part) !== key) continue
      let entry = activeStores.get(key)
      if (!entry) {
        const dir = ctx.dataDir(...botDataSegments(ref.platform, ref.botId))
        entry = buildStoreEntry(dir, part)
        fallbackStores.set(key, entry)
      }
      stores.add(entry.store)
    }
    return [...stores]
  }
  async function handleCommand(chat, text, explicit = false, bot?: BotRef) {
    const ref = bot ?? chat?.chatId ?? chat
    if (parseMemoryCommand(text)?.action !== 'forget') return storeFor(ref).handleCommand(chat, text, explicit)
    const [result, ...others] = await Promise.all(loginStores(ref).map(s => s.handleCommand(chat, text, explicit)))
    return others.find(r => r && !r.ok) || result
  }
  async function setNoMemory(qq, enabled, options, bot?: BotRef) {
    const source = bot ?? options?.bot
    const ref = resolveBotRef(source) ?? resolveBotRef(defaultBotRef())
    const key = JSON.stringify([ref?.key || '', partition(ref).self])
    const results = await Promise.all(loginStores(source).map(s => s.setNoMemory(qq, enabled, options)))
    const failure = results.find(r => !r.ok)
    if (failure) return failure
    const users = new Set(optOuts[key])
    if (enabled) users.add(String(qq))
    else users.delete(String(qq))
    optOuts[key] = [...users]
    writeJson(blockedFile, optOuts)
    if (enabled && ref) await experience.forget(ref.platform, ref.botId, partition(ref).self, String(qq))
    return results[0]
  }

  async function closeBot(bot: BotRef, { purge = false }: { purge?: boolean } = {}) {
    const ref = resolveBotRef(bot)
    if (!ref) return
    accountResources?.disposeBotScope(ref)
    const matches = (key: string) => !!storedScope(key, ref.key)
    for (const [key, fb] of fallbackStores) {
      if (!matches(key)) continue
      fb.store.close()
      fallbackStores.delete(key)
      activeStores.delete(key)
    }
    if (purge) {
      await experience.forget(ref.platform, ref.botId)
      for (const key of repository.scopes().filter(matches)) await repository.remove(key)
      delete claims[ref.key]
      writeJson(claimsFile, claims)
    }
  }
  async function tickAll(bot?: BotRef) {
    if (bot !== undefined || !activeStores.size) {
      const ref = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
      if (!isSandboxBot(ref)) await storeFor(bot).tick()
      return
    }
    for (const [key, entry] of [...activeStores]) {
      const ref = parseBotKey(entry.botKey)
      if (ref && entry.self !== (ctx.bots?.get?.(ref.botId, ref.platform)?.selfId || '')) continue
      if (isSandboxBot(ref) || (!ref && ctx.bots?.list?.().length)) continue
      await entry.store.tick()
    }
  }
  const learning = createPersonaLearning({
    config: () => ctx.root.config,
    ask: ctx.ask,
    active: () => ctx.scope.isActive,
  })
  ctx.on('dispose', () => learning.clear())
  const extra = {
    forBot: storeFor,
    forImport,
    listBots,
    add: (input, bot?: BotRef) => storeFor(bot ?? input?.bot ?? input?.chatId).add(input),
    addEvent: (input, bot?: BotRef) => storeFor(bot ?? input?.bot ?? input?.chatId).addEvent(input),
    topicScore: (text, bot?: BotRef) => storeFor(bot).topicScore(text),
    groupInterest: (room, user) => {
      const ref = resolveBotRef(room)
      if (!ref || isSandboxBot(ref)) return
      const id = personaScope.getStore() || partition(ref).persona
      const p = storeEntryFor(room, id).store.groupInterest(room, user)
      return p && { ...p, interests: learning.peek(id).interests }
    },
    privateContext: (room, user, persona) => {
      const source = storeEntryFor(room, persona).store
      const description = source.socialContext(room, user)
      if (!description) return
      const due = source.dueFollowUp(user)
      return {
        ...description,
        ...learning.peek(persona),
        followUp: due?.chatId === room ? due : null,
        mark: (id: string) => source.markFollowUpAsked(id),
      }
    },
    conversationWork: experience.forConversation,
    recordWork: experience.record,
    workAgreements: (room, actor, persona) => storeEntryFor(room, persona).store.workAgreements(room, actor),
    setWorkAgreement: (room, actor, persona, input) =>
      storeEntryFor(room, persona).store.setWorkAgreement(room, actor, input),
    dislikes: (qq, bot?: BotRef) => storeFor(bot).dislikes(qq),
    contextFor: (chat, sessionId?, bot?: BotRef) =>
      storeFor(bot ?? chat?.chatId ?? chat).contextFor(chat, sessionId),
    contextVia: (input, bot?: BotRef) =>
      storeFor(bot ?? input?.bot ?? input?.chatId).contextVia(input),
    noteVia: (input, bot?: BotRef) => storeFor(bot ?? input?.bot ?? input?.chatId).noteVia(input),
    lookupPerson: (chat, who, speakers?, bot?: BotRef) =>
      storeFor(bot ?? chat?.chatId ?? chat).lookupPerson(chat, who, speakers),
    lookupChat: (chat, group?, bot?: BotRef) =>
      storeFor(bot ?? chat?.chatId ?? chat).lookupChat(chat, group),
    affinityOf: (qq, bot?: BotRef) => storeFor(bot).affinityOf(qq),
    nudgeAffinity: (qq, delta, reason?, chatId?, bot?: BotRef) =>
      storeFor(bot ?? chatId).nudgeAffinity(qq, delta, reason, chatId),
    setAffinity: (qq, score, reason?, bot?: BotRef) => storeFor(bot).setAffinity(qq, score, reason),
    personMeta: (qq, bot?: BotRef) => storeFor(bot).personMeta(qq),
    syncAllPersonCards: (bot?: BotRef) => storeFor(bot).syncAllPersonCards(),
    organizeMemory: (chatId: string) => storeFor(chatId).organizeMemory(chatId),
    tick: tickAll,
    handleCommand,
    setNoMemory,
    closeBot,
  }
  const memory: MemoryStore = new Proxy({} as MemoryStore, {
    get: (_, k) =>
      k === NATIVE_MEMORY_VIEW || k === 'dispose'
        ? undefined
        : (extra as unknown as Record<string | symbol, any>)[k] ||
          (storeFor() as unknown as Record<string | symbol, any>)[k],
    has: (_, k) => k !== NATIVE_MEMORY_VIEW && (k in extra || k in storeFor()),
  })
  for (const scopeKey of repository.scopes()) {
    if (parseBotKey(scopeKey)?.botId.split('@')[0] === 'adapter-onebot-notrainmeow') continue
    const ref = scopeKey ? parseBotKey(scopeKey) : undefined
    if (!scopeKey || ref) await removeSeededOwnerFacts(storeFor(ref))
  }
  registerNativePreview?.(({ chatId }, page) => {
    if (!memoryConfig().enabled) return null
    return storeFor(chatId)?.[NATIVE_MEMORY_VIEW]?.(chatId, page) ?? null
  })

  registerMemoryChat(ctx, {
    handleCommand,
    memoryConfig,
    storeFor,
    partition,
    hub,
    supervisor,
    news,
    activity,
    memory,
    activeStores,
    experience,
    learn: async (room, source, input, reply) => {
      const bot = resolveBotRef(room)
      if (
        !bot ||
        isSandboxBot(bot) ||
        !ctx.scope.isActive ||
        ctx.root.config.debug ||
        !memoryConfig().enabled ||
        memoryConfig().adaptStyle === false ||
        ctx.bots?.get(bot.botId, bot.platform)?.selfId !== source.selfId
      )
        return
      const active = storeEntryFor(room, source.persona).store
      void learning.learn(source.persona, bot).catch((e) => ctx.logger.debug?.('人格兴趣暂不可用', e.message))
      await active.learnExchange(room, source.speakers, input, reply, source.contextAt || Date.now())
    },
  })
  async function sheet(req, body?) {
    const query = http.query(req) || {}
    const ref = resolveBotRef(botFromReq(req, body) ?? defaultBotRef())
    const current = partition(ref, panelPersonas(ctx).get(ref?.key))
    const personas = new Set([current.persona])
    // The original login's first store has no persona suffix. Keep it selectable
    // after an override without exposing it to a different login.
    if (ref)
      for (const key of [ref.key, ...repository.scopes(), ...activeStores.keys()]) {
        const identity = storedScope(key, ref.key)?.identity
        if (!identity) continue
        try {
          const [login, persona] = JSON.parse(identity)
          if (login === current.self && typeof persona === 'string' && persona) personas.add(persona)
        } catch {}
      }
    const persona = (body ?? query).persona || current.persona
    if (!personas.has(persona)) throw Error('人格或登录账号已改变，请重新加载')
    const part = partition(ref, persona)
    const account = JSON.stringify([part.botKey, part.self, part.persona])
    if (body && (body.account !== account || !Array.isArray(body.changes) || ctx.root.config.debug))
      throw Error('当前档案不可写或登录账号已改变，请重新加载')
    const target = storeEntryFor(ref, persona).store
    const room = (body ?? query).kind === 'room'
    // The legacy room table has no login column. Never expose it to a replacement login.
    const legacy = claims[ref?.key]
    const canRead = (where) => {
      const channel = roomOf(where.room)
      return (
        ref &&
        channel &&
        channel.botId === ref.botId &&
        channel.platform === ref.platform &&
        (!legacy || JSON.parse(legacy)[0] === part.self) &&
        target.remembers(where.user)
      )
    }
    let related: Set<string> | undefined
    if (!body && !room && query.similar === '1' && String(query.q || '').trim()) {
      // Reuse the previous ranked search, then re-apply the sheet's scope and visibility checks.
      const hits = await target.vectorHits(query.q).catch(() => [])
      related = new Set(target.page(query.q, { limit: 100, offset: 0 }, hits).items.map((m) => m.id))
    }
    const result = room
      ? await rooms.editFacts(persona, canRead, query, body?.changes)
      : body
        ? await target.saveLongTerm(body.changes)
        : target.longTermPage(query, related)
    if (partition(ref, persona).self !== part.self) throw Error('登录账号已更换')
    return { ...result, persona, personas: [...personas], account }
  }
  registerMemoryRoutes(ctx, {
    listBots,
    http,
    storeFor: panelStore,
    botFromReq,
    memoryConfig,
    loginStores,
    setNoMemory,
    defaultBotRef,
    sheet,
  })
  return memory
}
