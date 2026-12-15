import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { stableDefaultBot } from '../../../src/core/bot/default-bot.ts'
import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { configForBot, resolveBotRef, type BotRef } from '../../../src/core/config/bot-overrides.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { listPersonas, personaDataDir, personaNow } from '../../../src/persona/personas.ts'
import { createMood } from './state.ts'
import { MOOD_ACCOUNT, mergeMoods } from './account-follow.ts'
import { safeSegment } from '../../../src/core/module/context/bot-scope.ts'
import {
  changedProfileBindings,
  profileBindingOf,
  profileSource,
} from '../../../src/core/bot/profile-bindings.ts'
import { readJson, writeJson } from '../../../src/core/store/index.ts'

export const name = '心情'
export const usage = '在这里查看机器人的当前心情，并调整心情对表情、语音和回复节奏的影响。'

export const version = '1.0.0'

export const description = '她的心情：会随聊天起伏，影响表情 / 语音频率和回复快慢'

export const tab = 'mood'

export function apply(ctx, config) {
  const fallbackStore = new Map<string, ReturnType<typeof createMood>>()
  const defaultBotRef = (): BotRef =>
    stableDefaultBot(ctx.bots?.list?.() || [], ctx.root.config.owners || [])
  const moodFor = (bot?: BotRef) => {
    const target = resolveBotRef(bot) ?? resolveBotRef(defaultBotRef())
    const legacyFilePath = () => {
      const cfg = ctx.root.config
      const personaId = target
        ? boundPersona(cfg, {
            platform: target.platform,
            botId: target.botId,
            type: 'group',
            id: '',
          })
        : personaNow(cfg)
      return personaDataDir(cfg, personaId, 'mood.json')
    }
    if (typeof ctx.forBot === 'function') {
      return ctx.forBot(
        target,
        (scope) =>
          createMood({
            getConfig: () => ctx.root.config,
            getMoodConfig: () => scope.config,
            filePath: () => join(scope.dataDir(), 'mood.json'),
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
        getConfig: () => ctx.root.config,
        getMoodConfig: () => configForBot(ctx.root.config, 'mood', target),
        ...(dir ? { filePath: () => join(dir, 'mood.json'), legacyFilePath } : {}),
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
      if (!row || row.instanceId === sandboxAdapterId || row.instance === sandboxAdapterId) continue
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
      if (!ref || bot.id === sandboxAdapterId || ref.platform === 'sandbox') continue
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
    if (typeof ctx.botScopes === 'function') {
      for (const scope of ctx.botScopes()) {
        if (
          scope.platform === '_default' ||
          scope.platform === 'sandbox' ||
          scope.botId === sandboxAdapterId
        )
          continue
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
    const fallbackPersona = cfg?.persona?.current || ''
    return [...seen.values()].map((meta) => {
      const target = { platform: meta.platform, botId: meta.botId, type: 'group' as const, id: '' }
      let personaId = boundPersona(cfg, target)
      if (personaId === fallbackPersona && meta.instanceId && meta.instanceId !== meta.botId) {
        personaId = boundPersona(cfg, { ...target, botId: meta.instanceId })
      }
      const personaName = personas.find((p) => p.id === personaId)?.name || personaId
      const s = moodFor({ platform: meta.platform, botId: meta.botId }).state()
      const { history: _history, ...summary } = s
      return {
        ...meta,
        personaId,
        personaName,
        ...summary,
      }
    })
  }

  // 心情跟着账号走：同一个号（平台 + selfId）换了连接实例名后，把旧实例的心情接过来。
  // 旧的那份原样留着；当前这份已有内容时，先在同一目录备份一份。
  const accountInstances = (platform: string, selfId: string) => {
    const names = new Set<string>()
    const add = (id) => {
      if (!id) return
      names.add(String(id))
      names.add(safeSegment(String(id)))
    }
    for (const row of ctx.services?.get?.('bot-profiles')?.all?.() || []) {
      if (row?.platform !== platform || String(row.selfId || '') !== selfId) continue
      add(row.botId)
      add(row.instance)
    }
    for (const bot of ctx.bots?.list?.() || []) {
      if (bot?.platform === platform && String(bot.selfId || '') === selfId) add(bot.id)
    }
    return names
  }
  const selfIdOf = (platform: string, botId: string) => {
    const live = ctx.bots?.get?.(botId, platform)?.selfId
    if (live) return String(live)
    const rows = ctx.services?.get?.('bot-profiles')?.all?.() || []
    const row = rows.find(
      (r) => r?.platform === platform && (r.botId === botId || r.instance === botId) && r.selfId,
    )
    return row ? String(row.selfId) : ''
  }
  const followMood = (bot) => {
    if (ctx.scope?.isActive === false) return
    const ref = resolveBotRef(bot)
    if (!ref || ref.platform === 'sandbox' || ref.botId === sandboxAdapterId) return
    const given = bot && typeof bot === 'object' && typeof bot.selfId === 'string' ? bot.selfId : ''
    const selfId = given.trim() || selfIdOf(ref.platform, ref.botId)
    // 手动绑定了档案就只接那一份的心情；「只用自己的」和默认机器人都没有可接的心情。
    const bound = profileSource(profileBindingOf(ctx.root.config, ref.platform, ref.botId))
    if (!bound && !selfId) return
    const file = moodFor(ref).path()
    const own = dirname(file)
    const root = dirname(own)
    const sources = []
    if (bound) {
      if (bound.kind === 'bot' && bound.platform === ref.platform) {
        const dir = safeSegment(bound.botId)
        const state = dir === basename(own) ? null : readJson(join(root, dir, 'mood.json'), null)
        if (state && typeof state === 'object') sources.push(state)
      }
    } else {
      const known = accountInstances(ref.platform, selfId)
      for (const entry of existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
        if (!entry.isDirectory() || entry.name === basename(own)) continue
        const state = readJson(join(root, entry.name, 'mood.json'), null)
        if (!state || typeof state !== 'object') continue
        const account = state[MOOD_ACCOUNT]
        const same = account?.selfId
          ? account.platform === ref.platform && String(account.selfId) === selfId
          : known.has(entry.name)
        if (same) sources.push(state)
      }
    }
    const current = readJson(file, null)
    const merged = mergeMoods(current, sources, ref)
    const next = merged.state
    const account = next[MOOD_ACCOUNT]
    const recordAccount =
      Boolean(selfId) && (account?.platform !== ref.platform || account?.selfId !== selfId)
    if (!merged.changed && (!recordAccount || !current)) return
    if (recordAccount) next[MOOD_ACCOUNT] = { platform: ref.platform, selfId }
    if (merged.changed && current && (current.history || []).length) {
      writeJson(join(own, `mood.backup-${Date.now()}.json`), current)
    }
    writeJson(file, next)
    if (merged.changed)
      ctx.logger?.info?.(
        `[心情] 已把同一个号之前的心情接到 ${ref.platform}/${ref.botId}，原来那份没动`,
      )
  }
  const safeFollow = (bot) => {
    try {
      followMood(bot)
    } catch (error) {
      ctx.logger?.warn?.(`[心情] 接上同一个号之前的心情没成功：${error?.message || error}`)
    }
  }
  const onLogin = (event) => {
    const status = event?.bot?.status
    if (status && status !== 'online') return
    safeFollow({
      platform: event?.platform ?? event?.bot?.platform,
      botId: event?.botId ?? event?.bot?.id,
      selfId: event?.selfId ?? event?.bot?.selfId,
    })
  }
  ctx.on('login-added', onLogin)
  ctx.on('login-updated', onLogin)
  // 设置里改了档案绑定：马上按新的绑定接一次心情。
  ctx.on('config', (next, previous) => {
    for (const changed of changedProfileBindings(
      next?.profileBindings,
      previous?.profileBindings,
    )) {
      const live = ctx.bots?.get?.(changed.botId, changed.platform)
      safeFollow({ ...changed, ...(live?.selfId ? { selfId: String(live.selfId) } : {}) })
    }
  })
  for (const bot of ctx.bots?.list?.() || []) {
    if (bot?.status === undefined || bot.status === 'online')
      safeFollow({ platform: bot.platform, botId: bot.id, selfId: bot.selfId })
  }

  const registerReminder = ctx.reminder?.add ?? ctx.prompt
  registerReminder?.(({ chat }) => {
    if (!chat || chat.kind === 'system') return ''
    return moodFor(chat).contextLine(chat)
  })
  ctx.on('activity', (a) => {
    if (!a || String(a.chatId || '').startsWith('system:')) return
    const m = moodFor(a.chatId)
    if ((a.kind === 'out' || a.kind === 'mood') && (a.rawReply || a.reply)) {
      m.applyReplyTag(a.rawReply || a.reply, { chatId: a.chatId })
    }
  })

  ctx.server.get('/mood/history', async (req) => ({
    ok: true,
    history: moodFor(botFromReq(req)).state().history || [],
  }))

  ctx.server.get('/mood/emotions', async (req) => {
    const s = moodFor(botFromReq(req)).state()
    return {
      ok: true,
      items: s.emotionsItems,
      vector: s.emotions,
      at: s.emotionsAt,
      top: s.emotionTop,
    }
  })
  ctx.server.get('/mood/bots', async () => ({ ok: true, bots: listBots() }))

  return {
    forBot: moodFor,
    listBots,
    current: (bot?: BotRef) => moodFor(bot).current(),
    label: (bot?: BotRef) => moodFor(bot).label(),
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
    contextLine: (chat) => moodFor(chat).contextLine(chat),
  }
}
