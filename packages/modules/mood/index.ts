import { readJson, writeJson } from '../../../src/core/store/index.ts'
import { accountState } from '../../../src/core/module/context/bot-scope.ts'
import { join } from 'node:path'
import { resolveBotRef, type BotRef } from '../../../src/core/bot/ref.ts'
import { boundPersona, panelPersonas } from '../../../src/persona/bindings.ts'
import {
  listPersonas,
  personaDataDir,
  personaNow,
  personaScope,
  safeId,
} from '../../../src/persona/personas.ts'
import { chatPolicy } from '../../../src/core/module/context/chat-policy.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { createAffect } from './affect.ts'
import { createMood } from './state.ts'

export const scoped = true
export const name = '心情'
export const usage = '在这里查看机器人的当前心情，并调整心情对表情、语音和回复节奏的影响。'

export const version = '1.0.0'

export const description = '她的心情：会随聊天起伏，影响表情 / 语音频率和回复快慢'

export const tab = 'mood'

export function apply(ctx, config) {
  const accountResources = accountState(ctx)
  const fallbackStore = new Map<string, ReturnType<typeof createMood>>()
  const minds = new Map<string, ReturnType<typeof createAffect>>()
  function forIdentity(target) {
    const bound = () =>
      safeId(
        (target &&
          boundPersona(ctx.root.config, {
            platform: target.platform,
            botId: target.botId,
            type: 'group',
            id: '',
          })) ||
          ctx.root.config.persona?.current ||
          'dafeiyu',
      )
    const identity = () => safeId(personaScope.getStore() || chatPolicy.getStore()?.personaId || bound())
    let origin = ''
    const accountFile = (dir: string) => {
      const claim = join(dir, 'mood-origin.json')
      if (!origin) {
        origin = readJson(claim, null)?.persona || ''
        if (!origin) {
          origin = bound()
          if (ctx.scope.isActive && !ctx.root.config.debug) writeJson(claim, { persona: origin })
        }
      }
      const id = identity()
      return join(dir, id === origin ? 'mood.json' : 'mood-' + id + '.json')
    }
    const shared = () => {
      const persona = identity()
      const sandbox = isSandboxBot(target)
      const file = personaDataDir(
        ctx.root.config,
        persona,
        (sandbox ? 'sandbox-' : '') + 'affect-' + persona + '.json',
      )
      if (!minds.has(file))
        minds.set(
          file,
          createAffect(file, () => ctx.root.config.mood),
        )
      return minds.get(file)
    }
    return { identity, shared, accountFile }
  }
  ctx.on('dispose', () => {
    minds.clear()
    fallbackStore.clear()
  })
  const defaultBotRef = (): BotRef => {
    const list = ctx.bots?.list?.() || []
    const primary = list.find((b) => b.platform !== 'sandbox') || list[0]
    if (primary) return { platform: primary.platform, botId: primary.id }
    const owner = (ctx.root.config.owners || []).find((o) => o?.platform && o?.botId)
    if (owner) return { platform: owner.platform, botId: owner.botId }
    return undefined
  }
  const moodFor = (bot?: BotRef) => {
    const target = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
    const identity = forIdentity(target)
    const legacyFilePath = () => personaDataDir(ctx.root.config, identity.identity(), 'mood.json')
    if (accountResources) {
      return accountResources.forBot(
        target,
        (scope) =>
          createMood({
            ...identity,
            getConfig: () => ctx.root.config,
            getMoodConfig: () => ctx.root.config.mood,
            filePath: () => identity.accountFile(scope.dataDir()),
            legacyFilePath,
            dsh: ctx.harness,
            log: ctx.logger,
            active: () => ctx.scope.isActive && !scope.signal.aborted,
          }),
        { key: 'mood-state' },
      )
    }
    const key = target ? target.key : '_default'
    let inst = fallbackStore.get(key)
    if (!inst) {
      const dir =
        typeof ctx.dataDir === 'function'
          ? ctx.dataDir('bots', target?.platform || '_default', target?.botId || '_default')
          : undefined
      inst = createMood({
        ...identity,
        getConfig: () => ctx.root.config,
        getMoodConfig: () => ctx.root.config.mood,
        ...(dir ? { filePath: () => identity.accountFile(dir), legacyFilePath } : {}),
        dsh: ctx.harness,
        log: ctx.logger,
        active: () => ctx.scope?.isActive !== false,
      })
      fallbackStore.set(key, inst)
    }
    return inst
  }
  const botFromReq = (req): BotRef => {
    const q = (ctx.server?.query ?? ctx.http?.query)?.(req) || {}
    if (q.platform && q.botId) return { platform: q.platform, botId: q.botId }
    return undefined
  }
  const listBots = (connectionsOverride?: Array<Record<string, any>>) => {
    const cfg = ctx.root.config
    const seen = new Map<string, Record<string, any>>()
    const configured = Array.isArray(connectionsOverride)
      ? connectionsOverride
      : ctx.services?.get?.('bot-connections')?.list?.() || []
    for (const row of Array.isArray(configured) ? configured : []) {
      if (!row) continue
      const ref = resolveBotRef({
        platform: row.platform,
        botId: row.id || row.botId || row.instanceId,
      })
      if (!ref) continue
      seen.set(ref.key, {
        key: ref.key,
        platform: ref.platform,
        botId: ref.botId,
        instanceId: row.instanceId || row.instance || '',
        selfId: row.selfId || '',
        appId: row.appId || '',
        nickname: row.nickname || '',
        avatar: row.avatar || '',
        status: row.status || 'offline',
        stage: row.stage || (row.status === 'online' ? 'connected' : 'offline'),
        statusReason: row.reason || '',
        enabled: row.enabled !== false,
        adapterEnabled: row.adapterEnabled !== false,
      })
    }
    for (const bot of ctx.bots?.list?.() || []) {
      const ref = resolveBotRef(bot)
      if (!ref) continue
      const prev = seen.get(ref.key)
      seen.set(ref.key, {
        key: ref.key,
        platform: ref.platform,
        botId: ref.botId,
        instanceId: prev?.instanceId || '',
        selfId: prev?.selfId || bot.selfId || '',
        appId: prev?.appId || '',
        nickname: prev?.nickname || bot.user?.name || '',
        avatar: prev?.avatar || bot.user?.avatar || '',
        status: prev?.status || 'online',
        stage: prev?.stage || 'connected',
        statusReason: prev?.statusReason || '',
        enabled: prev ? prev.enabled : true,
        adapterEnabled: prev ? prev.adapterEnabled : true,
      })
    }
    if (accountResources) {
      for (const scope of accountResources.botScopes()) {
        if (scope.platform === '_default') continue
        if (!seen.has(scope.key)) {
          seen.set(scope.key, {
            key: scope.key,
            platform: scope.platform,
            botId: scope.botId,
            instanceId: '',
            selfId: '',
            appId: '',
            nickname: '',
            avatar: '',
            status: 'offline',
            stage: 'offline',
            statusReason: '',
            enabled: true,
            adapterEnabled: true,
          })
        }
      }
    }
    const personas = listPersonas()
    const byAccount = panelPersonas(ctx, configured)
    return [...seen.values()].map((meta) => {
      const target = { platform: meta.platform, botId: meta.botId, type: 'group' as const, id: '' }
      const personaId = byAccount.get(meta.key) || boundPersona(cfg, target)
      const personaName = personas.find((p) => p.id === personaId)?.name || personaId
      const s = personaScope.run(personaId, () => moodFor(target).state())
      const { history: _history, ...summary } = s
      return {
        ...meta,
        personaId,
        personaName,
        ...summary,
      }
    })
  }

  const active = () => ctx.scope?.isActive !== false && ctx.root.config.mood?.enabled !== false
  const contextLine = (chat) => active() ? moodFor(chat).contextLine(chat) : ''
  ctx.prompt.context('mood', ({ chat }) => !chat || chat.kind === 'system' ? '' : contextLine(chat))
  ctx.on('activity', (a) => {
    if (!active() || !a || String(a.chatId || '').startsWith('system:')) return
    if ((a.kind === 'out' || a.kind === 'mood') && (a.rawReply || a.reply)) {
      moodFor(a.chatId).applyReplyTag(a.rawReply || a.reply, { chatId: a.chatId })
    }
  })

  const panelState = (req) => {
    const bot = resolveBotRef(botFromReq(req)) ?? resolveBotRef(defaultBotRef())
    const persona = panelPersonas(ctx).get(bot?.key)
    return persona ? personaScope.run(persona, () => moodFor(bot).state()) : moodFor(bot).state()
  }
  ctx.server.get('/mood/history', async (req) => ({
    ok: true,
    history: panelState(req).history || [],
  }))

  ctx.server.get('/mood/emotions', async (req) => {
    const state = panelState(req)
    const s = state.affect || state
    return {
      ok: true,
      items: s.emotionsItems,
      vector: s.emotions,
      at: s.emotionsAt || s.at,
      top: s.emotionTop,
    }
  })
  ctx.server.get('/mood/bots', async () => ({ ok: true, bots: listBots() }))

  return {
    forBot: moodFor,
    listBots,
    current: (bot?: BotRef) => moodFor(bot).common()?.value ?? moodFor(bot).current(),
    label: (bot?: BotRef) => moodFor(bot).common()?.label ?? moodFor(bot).label(),
    workOutcome: (task) => {
      if (!task.persona || !active()) return
      personaScope.run(task.persona, () =>
        moodFor(task.room).workOutcome(task.state, Date.now() - task.created),
      )
    },
    state: (bot?: BotRef) => moodFor(bot).state(),
    effects: (bot?: BotRef) => moodFor(bot).effects(),
    nudge: (d, reason, chatId = '', bot?: BotRef) =>
      moodFor(bot ?? chatId).nudge(d, reason, chatId),
    feel: (emotion, opts: Record<string, any> = {}) =>
      moodFor(opts?.bot ?? opts?.chatId).feel(emotion, opts),
    importEmotions: (raw, opts: Record<string, any> = {}) =>
      moodFor(opts?.bot).importEmotions(raw, opts),
    emotions: (bot?: BotRef) => moodFor(bot).emotions(),
    emotionProfile: (key, bot?: BotRef) => moodFor(bot).emotionProfile(key),
    applyReplyTag: (rawReply: string, opts: Record<string, any> = {}) =>
      moodFor(opts?.bot ?? opts?.chatId).applyReplyTag(rawReply, opts),
    contextLine,
  }
}
