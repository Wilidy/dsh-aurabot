import { safeMode } from '../../src/core/runtime/safe-mode.ts'
import { withRenderTarget } from '../../src/core/module/context/execution.ts'
import { canvasTree } from '../../src/core/config/state/files.ts'
import { MissingVoiceRenderer } from '../../src/core/message/element/voice-element.ts'
import { processClock } from '../../src/core/support/time/time-zone.ts'
import { lifecycle } from './runtime/lifecycle.ts'
import { migrateSessionTitles } from '../modules/chat/session/ownership.ts'
import { createOwnerPairing } from '../../src/core/bot/owner-pairing.ts'
import { createIdentityDirectory } from '../../src/core/store/identity.ts'
import { createBotProfiles } from '../../src/core/store/bot-profiles.ts'
import { createSessionStore } from '../modules/chat/store/sessions.ts'
import { createChatEngines, createChatHub } from './runtime/chat-engine.ts'
import { createPluginJournal } from './runtime/journal.ts'
import { createOutboundRuntime } from './runtime/outbound.ts'
import { createMessageCounts } from './runtime/message-counts.ts'
import { createTransport } from './runtime/transport.ts'
import { createMessageFeed, registerMessageFeed } from './runtime/message-feed.ts'
import { createChatGateway } from './runtime/chat-gateway.ts'
import { registerUpdateRoutes } from './panel/system/update.ts'
import { registerDiagnostics } from './panel/platform/diagnostics.ts'
import { registerBackups } from './panel/system/backups.ts'
import { registerLocalRoutes } from './panel/system/local.ts'
import { registerConnectionRoutes } from './panel/platform/connect.ts'
import { migrateBilibiliSessions } from './panel/platform/bilibili-session.ts'
import { biliQrFailureMessage, startBiliQr } from '../modules/bilibili/qr.ts'
import { qrSessions } from '../qr-sessions.ts'
import { qqScanSessions } from '../adapters/qq/qq-official/src/qr.ts'
import {
  createNotRainMeowController,
  stopNotRainMeowDaemon,
} from '../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { faceService } from '../../src/core/message/media/sticker.ts'
import { connectionRows, registerBootstrap } from './panel/system/bootstrap.ts'
import { registerNoticeHandling } from './panel/platform/notifications.ts'
import { registerActivityRoutes } from './panel/agent/activity.ts'
import { registerOutboundPolicyRoutes } from './panel/agent/outbound-policy.ts'
import { registerConfigRoutes } from './panel/system/config.ts'
import { registerPermissionRoutes } from './panel/system/permissions.ts'
import { registerPersonaRoutes } from './panel/agent/personas.ts'
import { registerV1Migration } from './panel/system/v1-migration.ts'
import { registerModuleRoutes } from './panel/system/modules.ts'
import { registerContributors } from './panel/system/contributors.ts'
import { registerBridgeRoutes } from './panel/platform/open-api.ts'
import { consoleListener } from './panel/system/listener.ts'
import { registerModelRoutes } from './panel/agent/models.ts'
import { registerAvatarRoutes } from './panel/platform/avatar.ts'
import { registerFontRoute } from './panel/platform/font.ts'
import { readFileSync, mkdirSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { acquireInstance } from '../../src/core/runtime/instance.ts'
import { ROOT as packageRoot } from '../../src/core/support/util/root.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  loadConfig,
  commitConfig,
  commitGroupClone,
  commitNewInstance,
  publicConfig,
  ownerAuthorizationRevision,
} from '../../src/core/config/index.ts'
import { quietWindowOf } from '../../src/core/support/time/time-window.ts'
import { createLogger } from '../../src/core/support/log/logger.ts'
import { registerSecret } from '../../src/core/support/log/redact.ts'
import {
  workspaceDirOf,
  allWorkspaceDirsOf,
  WORKSPACE_TITLE,
  TOOL_WORKSPACE_TITLE,
} from '../../src/core/config/workspace.ts'
import { createPersonaMemoryRuntime } from './runtime/persona-memory.ts'
import { realWorkspace } from '../../src/core/runtime/workspace-move.ts'
import { checkAllowed } from '../../src/chat/policy/rules/access.ts'
import { canDelegate, commandKey } from '../../src/chat/policy/rules/delegation.ts'
import { localMediaServices } from '../../src/local/services.ts'
import { createLocal } from '../../src/local/index.ts'

import { createSendEvents } from '../../src/core/bot/send-events.ts'
import { roomOf } from '../../src/core/bot/room.ts'
import { childGuard, hostProgram, toolDenial } from '../modules/chat/subagent/policy.ts'
import { listHostModels } from '../../src/core/llm/catalog.ts'
import { credentialFailure, resetModelAvailability } from '../../src/core/llm/availability.ts'
import { chatPolicy } from '../../src/core/module/context/chat-policy.ts'
import { askModel, defaultModel, type AskModelOptions } from '../../src/core/llm/index.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { createInboundFilter } from '../../src/chat/inbound/filter/global-access.ts'
import { ownerRoom, isOwnerOf, ownerId, setOwnerBots } from '../../src/core/config/owners.ts'
import { createDialogue } from '../../src/core/llm/session-turn.ts'
import { createMediaAccess } from '../../src/core/message/media/media.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { dataDir, ensureDir } from '../../src/core/store/index.ts'
import { sessionStreamProxy } from '../../src/core/llm/usage/proxy.ts'
import { createContextUsage } from '../../src/core/llm/usage/context.ts'
import { resetKeys } from '../../src/core/llm/usage/account.ts'
import { initUsage, usageReport, closeUsage, usageOwner, resetUsage } from '../../src/core/llm/usage/usage.ts'
import { createBotsAccessor } from '../../src/core/bot/instance/registry.ts'
import { registerDebugRoutes } from './debug.ts'
import {
  aurabotSystemPrompt,
  listPersonas,
  readPersona,
  currentPersonaText,
  resolvePersonaId,
  rulesText,
  seedPersonas,
  personaNow,
} from '../../src/persona/personas.ts'
import { readLook, lookReferences, appearanceBlock } from '../../src/persona/persona-look.ts'
import { initialSwitches, restorePolicy } from '../../src/core/module/kernel/sources.ts'
import { createModules, API_VERSION } from '../../src/core/module/index.ts'
import { createCommunity } from '../../src/core/module/market/community.ts'
import { proxyOptions } from '../../src/core/config/github-mirrors.ts'
import { createApprovalRelay } from '../../src/security/approval.ts'
import { captureSystemPrompt } from '../../src/security/leak-guard.ts'
import { pauseSessionOpening, resumeSessionOpening } from '../modules/chat/session/reset-guard.ts'
import { archiveMappedSessions } from '../modules/chat/session/ownership.ts'
import { applyPendingReset, applyPendingRollback } from './backup/reset.ts'
import { applyPendingRestore, pendingModules, setPendingModules } from './backup/backup.ts'
import { cleanText } from '../../src/core/support/util/text.ts'
import { createBridge } from '../../src/core/runtime/bridge.ts'
import { createDangerGuard, safeOwnedSession } from '../../src/security/danger.ts'
import { createAuditor } from '../modules/autotelic/index.ts'
import { setDownloadLimit, setLanFileDirectory, setSsrpMode } from '../../src/core/net/index.ts'
import { BUILTINS } from '../index.ts'
import { ensureDevBuild, underTest } from './support.ts'
import { createHttp } from './http.ts'

export const name = 'aurabot'
export const inject = [
  'agents',
  'sessions',
  'webServer',
  'timer',
  'workspaceRegistry',
  'attachments',
  'systemPrompt',
  'tools',
  'llm',
]

const ROOT = packageRoot
const PKG = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  } catch (error) {
    return { version: '?' }
  }
})()
const VERSION = PKG.version
const STARTED_AT = Date.now()
const PREFIX = '/aurabot/api'

export function apply(ctx) {
  const release = acquireInstance()
  try {
    ctx.effect(() => release, 'aurabot: 运行实例')
    return startAuraBot(ctx)
  } catch (error) {
    release()
    throw error
  }
}

function startAuraBot(ctx) {
  let previousData: string | undefined
  let rolledBack: { snapshotId: string; archivedCurrent: string } | undefined
  let resetError = ''
  try {
    previousData = applyPendingReset()
    rolledBack = applyPendingRollback()
  } catch (error) {
    resetError = error instanceof Error ? error.message : String(error)
  }
  if (!resetError) {
    prepareStorage()
    resumeSessionOpening(ctx)
  }
  const debugSwitch = { on: false }
  const logger = createLogger({ dsh: ctx, debugEnabled: () => debugSwitch.on })
  const log = logger.child('core')
  if (resetError) log.error('数据重置未完成：' + resetError)
  if (previousData) log.info('数据已重置，原目录已归档：' + previousData)
  if (rolledBack)
    log.info(
      '已回滚至历史快照：' +
        rolledBack.snapshotId +
        (rolledBack.archivedCurrent
          ? '（当前数据已自动备份至 ' + rolledBack.archivedCurrent + '）'
          : ''),
    )
  ensureDevBuild(log, ctx)
  const bootId = randomUUID()

  let panelCoreReady = false

  let modsReady = false

  try {
    const restored = applyPendingRestore(Date.now(), restorePolicy(BUILTINS))
    if (restored) log.info(`已恢复备份：${restored} 个文件，原来的文件在 backups/ 里留了底`)
  } catch (error) {
    log.error('恢复备份失败：', error.message)
  }
  let cfg = loadConfig(restorePolicy(BUILTINS), initialSwitches(BUILTINS))
  const serverTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const setTimeZone = processClock()
  ctx.effect(() => {
    setTimeZone(cfg.timeZone)
    return () => setTimeZone('')
  })
  const migratedSessions = migrateBilibiliSessions(cfg)
  if (migratedSessions !== cfg) cfg = commitConfig(migratedSessions, cfg)
  debugSwitch.on = cfg.ext?.logger?.debug === true
  if (cfg.owners.length && !ownerAuthorizationRevision(cfg)) {
    try {
      cfg = commitConfig(cfg, cfg)
    } catch {
      log.warn('初始化主人授权记录失败，本次启动使用会话授权')
    }
  }

  let mods = null
  let bridge = null

  let backup: ReturnType<typeof registerBackups> | undefined

  const getConfig = () => cfg
  const filter = createInboundFilter(() => cfg.inboundAccess)

  const servicesRuntime = lifecycle((message, error) => log.warn(message, String(error)))
  const onRunning = servicesRuntime.register
  let runtime: AbortController | undefined
  let switchRevision = 0
  let unloaded = false
  const personaMemoryRuntime = createPersonaMemoryRuntime({
    getConfig,
    selfIdOf: (chatId) => {
      const room = roomOf(chatId)
      return room ? (botRegistry.get(room.botId, room.platform)?.selfId ?? '') : ''
    },
  })
  setLanFileDirectory(() => getConfig().security.lanFileDirectory)
  setDownloadLimit(() => getConfig().files.maxMB * 1024 ** 2)
  setSsrpMode(() =>
    getConfig().security && getConfig().security.ssrfMode === 'loose' ? 'loose' : 'strict',
  )
  const secrets = () => {
    const extraVoices = cfg.ext?.voice?.instances
    for (const vc of [cfg.voice, ...(Array.isArray(extraVoices) ? extraVoices.map(row => row?.config) : [])]) {
      if (!vc) continue
      registerSecret(vc.fishApiKey)
      registerSecret(vc.asrApi?.apiKey)
      registerSecret(vc.asrApi?.modelscopeToken)
      registerSecret(vc.volcano?.apiKey)
      registerSecret(vc.minimax?.apiKey)
      registerSecret(vc.breeze?.key)
      registerSecret(vc.breeze?.password)
      for (const pool of Object.values<any>(vc.keyPools || {})) {
        for (const account of pool?.accounts || []) registerSecret(account?.apiKey)
      }
    }
    registerSecret(cfg.imageGen.apiKey)
    for (const e of cfg.imageGen.fallbacks || []) registerSecret(e.apiKey)
    registerSecret(cfg.bridge.token)
    registerSecret(cfg.ext?.['server-satori']?.token)
    registerSecret(cfg.backup?.remote?.token)
    registerSecret(cfg.backup?.remote?.webdav?.password)
  }
  let pluginConfigApplied: Promise<void> = Promise.resolve()
  const setConfig = (next, seededPlugin?: string) => {
    const before = cfg

    cfg = commitConfig(migrateBilibiliSessions(next), before, mods?.isReusable)
    setTimeZone(cfg.timeZone)
    if (before.timeZone !== cfg.timeZone) mods?.rescheduleCron()
    hub?.recheckTasks?.()
    debugSwitch.on = cfg.ext?.logger?.debug === true
    secrets()
    if (!cfg.enabled || !before.enabled) {
      if (mods && before.enabled !== cfg.enabled) {
        const revision = ++switchRevision
        const enabling = cfg.enabled
        const stopped = enabling ? null : stopRuntime()
        pluginConfigApplied = pluginConfigApplied
          .then(async () => {
            if (stopped) await stopped
            if (unloaded) return
            if (!enabling) await mods.sync()
            else if (revision === switchRevision && cfg.enabled) await startRuntime()
          })
          .catch((error) => {
            log.warn('切换机器人总开关失败', error.message)
          })
      }
      return cfg
    }
    if (
      bridge &&
      (before.bridge.dshTools !== cfg.bridge.dshTools ||
        before.persona.current !== cfg.persona.current)
    )
      bridge.refresh()
    const globalChange = before.safeMode !== cfg.safeMode
    const moduleChanges = [
      ...new Set([...Object.keys(before.modules), ...Object.keys(cfg.modules)]),
    ].filter((id) => JSON.stringify(before.modules[id]) !== JSON.stringify(cfg.modules[id]))
    if (mods && (globalChange || moduleChanges.length)) mods.stopDisabled()
    if (mods && JSON.stringify(before.local) !== JSON.stringify(cfg.local)) refreshLocalServices()
    mods?.emit('config', cfg, before)

    if (mods && before !== cfg) {
      const current = runtime
      const after = cfg.ext
      const nextModules = cfg.modules
      pluginConfigApplied = pluginConfigApplied
        .then(async () => {
          if (!current || current.signal.aborted) return

          const started = moduleChanges.filter(
            (id) => before.modules[id]?.enabled !== true && nextModules[id]?.enabled === true,
          )
          const prior = { ...before.ext }
          if (seededPlugin) prior[seededPlugin] = after[seededPlugin]
          for (const id of started) prior[id] = after[id]
          if (moduleChanges.some(id => id === 'filter' || !nextModules[id]) ||
              Object.keys(prior).some(id => Array.isArray(prior[id]?.instances) &&
                (!Array.isArray(after[id]?.instances) || prior[id].instances.length !== after[id].instances.length)) ||
              JSON.stringify(before.ext?.filter) !== JSON.stringify(after.filter)) await mods.refreshGroups()
          await mods.reloadOnConfigChange(prior, after)
          if (globalChange) await mods.sync()
          else if (moduleChanges.length) await mods.syncSelected(moduleChanges)
          if (!current.signal.aborted && cfg.enabled) hub?.remountAll()
        })
        .catch((error) => {
          log.warn('刷新插件配置失败', error.message)
        })
    }
    if (JSON.stringify(before.backup?.remote) !== JSON.stringify(cfg.backup?.remote))
      backup?.scheduleRemoteBackup()
    return cfg
  }
  secrets()
  seedPersonas(true)
  initUsage(() => mods?.services.get('database') ?? null)

  const variable = (n, fn) =>
    onRunning(
      () =>
        ctx.systemPrompt.variable(n, (...args) => captureSystemPrompt(n, cleanText(fn(...args)))),
      `aurabot: 变量 ${n}`,
    )
  const rulesOpts = (kind) => (mods ? { off: mods.builtinOff(), extra: mods.rules(kind) } : {})

  const rewrite = (event, text, ...args) => {
    const r = mods ? mods.filterSync(event, text, ...args) : text
    return typeof r === 'string' ? r : r === null ? '' : text
  }
  variable('aurabot_system', () => rewrite('system', aurabotSystemPrompt()))
  variable('aurabot_persona', () => {
    const policy = chatPolicy.getStore()
    if (policy ? !policy.personaInstance : !mods?.services.get('persona')) return ''
    const id = resolvePersonaId(personaNow(cfg))
    return rewrite('persona', currentPersonaText(id) + appearanceBlock(id))
  })
  variable('aurabot_rules_private', () => {
    const base = rewrite('rules', rulesText('private', cfg, rulesOpts('private')), 'private')

    return (
      base +
      (cfg.security && cfg.security.dangerConfirm
        ? '\n【危险命令】终端命令如果被安全策略拦下（删根目录/格式化/关机/下载后直接执行等），把命令原文和原因如实告诉主人，等主人回复「确认」后再重试；不要换一种写法绕过。'
        : '')
    )
  })
  variable('aurabot_rules_social', () =>
    rewrite('rules', rulesText('social', cfg, rulesOpts('social')), 'social'),
  )
  variable('aurabot_rules_group_owner', () => {
    const base = rewrite(
      'rules',
      rulesText('group-owner', cfg, rulesOpts('group-owner')),
      'group-owner',
    )
    return (
      base +
      (cfg.security && cfg.security.dangerConfirm
        ? '\n【危险命令】终端命令如果被安全策略拦下（删根目录/格式化/关机/下载后直接执行等），把命令原文和原因如实告诉主人，等主人回复「确认」后再重试；群里不做绕过。'
        : '')
    )
  })

  const messageCounts = createMessageCounts(dataDir(), logger.child('stats'))
  const messageFeed = createMessageFeed(() => getConfig().local.ffmpegPath)
  onRunning(() => messageFeed.clear, '实时消息')
  const sendEvents = createSendEvents(
    (name, data) => mods && !mods.canSend(data)
      ? Promise.resolve(true)
      : mods?.claim(name, data) ?? Promise.resolve(false),
    async (name, data) => {
      messageFeed.sent(data)
      try {
        await recordSent(data)
      } catch (error) {
        logger.warn('记录已发送消息失败', String(error))
      }
      messageCounts.sent(data.elements)
      mods?.emit(name, data)
    },
  )
  let hub = null
  let dangerGuard = null
  let approvalRelay = null
  const directory = createIdentityDirectory(
    () => {
      ensureDir(dataDir())
      return dataDir('identity.sqlite')
    },
    getConfig,
    (owners) => setConfig({ ...getConfig(), owners }),
    () => hub?.recheckTasks?.(),
  )
  const botProfiles = createBotProfiles()
  const pairing = createOwnerPairing(getConfig, setConfig)
  const gateway = createChatGateway({
    directory,
    ctx,
    logger,
    getConfig,
    personaMemoryRuntime,
    engines: () => engines,
    matching: input => (mods?.chatInstances() ?? []).filter(item => mods.accepts(item.key, input)),
    basic: session => {
      const selected = mods?.basicPolicy(session)
      if (!selected) return
      const { policy, lifetime } = selected
      if (!policy.modelInstance) {
        log.warn('没有可响应的模型，请在当前分组或上级分组启用模型插件')
        return Promise.resolve()
      }
      const account = session.bot.selfId
      const persona = policy.personaInstance ? policy.personaId || cfg.persona.current : ''
      return askModel(ctx, {
        cfg, text: session.content, system: persona ? currentPersonaText(persona) : '',
        model: policy.model, signal: lifetime,
      }).then(async text => {
        if (!text?.trim() || lifetime?.aborted || session.bot.selfId !== account ||
            adapterRegistry.get(session.bot.id, session.bot.platform) !== session.bot ||
            mods?.basicPolicy(session)?.policy.signature !== policy.signature) return
        await session.send(text)
      }).catch(error => { if (!lifetime?.aborted) log.warn('基础问答失败', error.message) })
    },
    claimReply: (chat, userId, text) =>
      dangerGuard?.handleReply(chat, userId, text) ||
      approvalRelay?.handleReply(chat, userId, text),
  })
  const { flushOutbox } = gateway
  const { botRegistry, adapterRegistry, pipeline, dispatchInbound, recordSent, recentSent, closeQuoteHistory } =
    createTransport({
      filter,
      pairing,
      directory,
      database: () => mods?.services.get('database'),
      getConfig,
      log: logger.child('adapter'),
      speak: async (text) => {
        const voice = await tts.speak(text)
        return typeof voice === 'string' ? voice : String(voice?.file ?? '')
      },
      emit: (event, payload) => mods?.emit(event, payload),
      hasListeners: (event) => mods?.hasListeners(event) ?? false,
      emitAsync: (event, data) => mods?.emitAsync(event, data) ?? Promise.resolve(),
      sendEvents,
      acceptsGroup: input => mods?.accepts(undefined, input) ?? true,
      canSend: input => mods?.canSend(input) ?? true,
      onReceive: messageFeed.receive,
      beforeMessage: (bot, message) => {
        if (message.userId !== bot.selfId) {
          messageCounts.stats.bump('received')
          messageCounts.activity.record('received', bot.platform, message.userId)
        }
        return gateway.beforeMessage(bot, message)
      },
      beforeEvent: (event, data, bot, enqueue) =>
        gateway.beforeEvent(event, data, bot, enqueue),
      respond: (session) => {
        const claimed = withRenderTarget(session, () => gateway.respond(session, adapterRegistry))
        return claimed ? claimed.result : mods?.emitAsync('llm', session)
      },
    })

  onRunning(() =>
    adapterRegistry.onChange(() => {
      const liveConnections = adapterRegistry.connections()
      void botProfiles.sync(liveConnections)
    }),
  )
  onRunning(() => botRegistry.on('online', (bot) => mods?.emit('bot/online', bot)))
  onRunning(() =>
    botRegistry.on('offline', (bot, reason) => mods?.emit('bot/offline', bot, reason)),
  )
  ctx.effect(() => () => adapterRegistry.stopAll(), 'aurabot: 适配器下线')

  const local = createLocal({ getConfig, log: logger })
  const mutes = () => mods?.services.get('mutes') ?? null
  pipeline.setGrant((session, info) => canDelegate(getConfig(), session, commandKey(info)))

  async function listModels() {
    if (!runtime || !cfg.enabled) return []
    const current = runtime
    const out = await listHostModels(ctx)
    if (current.signal.aborted) return []
    modelCache = out
    return out
  }

  let modelCache = null
  onRunning(() => {
    const refresh = () => void listModels().catch(() => {})
    let timer = setTimeout(refresh, 3000)
    timer.unref?.()
    const invalidate = () => {
      resetModelAvailability(ctx)
      clearTimeout(timer)
      timer = setTimeout(refresh, 250)
      timer.unref?.()
    }
    const events = ['llm/adapters-updated', 'llm/models-updated', 'credentials/reference-updated', 'credentials/record-updated']
    const off = events.map((name) => ctx.on(name, invalidate))
    return () => {
      clearTimeout(timer)
      for (const dispose of off) dispose?.()
    }
  })

  const use = (id) => mods?.use(id) || null
  const stickersFor = (bot, owner?: string) => {
    const library = () => {
      const account = bot()
      return account?.selfId ? mods?.use('stickers', owner)?.of?.(account) : undefined
    }
    return {
      match: (q) => library()?.match(q) ?? null,
      elementFor: (it) => library()?.elementFor(it) ?? null,
      markUsed: (md5) => library()?.markUsed(md5),
      pickForReply: (t) => library()?.pickForReply(t) ?? null,
      collect: async (el, chatId, current) =>
        library()?.collect(el, chatId, current) ?? { ok: false, reason: '表情包模块关着' },
      library: () => library()?.library() ?? { items: [] },
      recognize: (raw: Buffer, hint: string) => library()?.recognize(raw, hint),
      labels: () => library()?.labels,
    }
  }
  const tts = {
    canRender: input => mods?.hasRenderer('voice', input) ?? false,
    renderInTransport: () => true,
    speak: async (text, opts?) => {
      const v = mods?.use('voice')
      if (!v?.speak) throw new MissingVoiceRenderer('当前没有语音渲染器')
      return v.speak(text, opts)
    },
  }

  const generate = async (options: AskModelOptions): Promise<string> => {
    if (!runtime || !cfg.enabled) throw Error('机器人总开关已关闭')
    return mods.services.require('llm').generate(options)
  }
  onRunning(() =>
    setOwnerBots(
      () => botRegistry.list(),
      (platform, id) => adapterRegistry.instanceOf(platform, id) === sandboxAdapterId,
    ),
  )
  const engines = createChatEngines({
    active: () => Boolean(runtime && cfg.enabled),
    registry: botRegistry,
    log: logger.child('chat'),
    ownerChat: () => ownerRoom(getConfig()),
    instances: () => mods?.chatInstances() ?? [],
    modules: () => mods, getConfig,
    configured: () => mods?.configuredChats() ?? [],
    dsh: ctx,
    openStore: (instance, scope) => createSessionStore({ getConfig, scope, instance }),
    create: (bot, scope, binding) =>
      createChatHub({
        binding,
        recentSent,
        bot,
        scope,
        resolveBot: (id, platform) => botRegistry.get(id, platform),
        getConfig,
        local,
        ctx,
        logger,
        stickers: stickersFor(bot, binding?.key),
        tts,
        use: id => mods?.use(id, binding?.key) ?? null,
        mutes,
        personaMemoryRuntime,
        generate,
        modules: () => mods,
        models: () => modelCache,
        deniedTools: () => bridge?.deniedTools() || [],
      }),
  })
  hub = engines.router
  onRunning(() => {
    void migrateSessionTitles(ctx, getConfig, log).catch((error) =>
      log.warn('迁移会话标题失败：' + error.message),
    )
  })
  const contextUsage = createContextUsage(
    () => mods.registeredNames(),
    (id) => mods.toolCounts(id),
    (id) => {
      const persona = id && hub.personaOf(id)
      return persona ? currentPersonaText(persona) : ''
    },
    (id) => usageOwner(id ? hub.chatOfSession(id) : ''),
  )
  onRunning(() =>
    ctx.on(
      'llm/stream',
      sessionStreamProxy(
        (id) => childGuard(id)?.chatId || hub.chatOfSession(id),
        (id) => ctx.sessions?.get(id)?.header?.parentSession,
        contextUsage.observe,
        (provider, error) => credentialFailure(ctx, provider, error),
        request => ctx.llm.stream(request),
        contextUsage.remember,
        (id, name) => childGuard(id)?.visible?.(name) ?? (!hostProgram(name) || !hub.checkChatTool?.(id, name)),
      ),
    ),
  )
  const http = createHttp({ ctx, getConfig, log, prefix: PREFIX, getMods: () => mods })
  registerMessageFeed(http, ctx, messageFeed, (id, platform) => botRegistry.get(id, platform))
  const {
    send,
    readBody,
    readRaw,
    query,
    answer,
    route,
  } = http
  const { outbound, wirePolicySources, deliverModule } = createOutboundRuntime({
    getConfig,
    logger,
    hub,
    use,
  })

  const core = {
    hub,
    local,
    mutes,
    logger,
    bridge: null as unknown,

    bots: createBotsAccessor(botRegistry),
    canReadMedia: (bot, message) =>
      checkAllowed(getConfig(), {
        kind: message.type,
        groupId: message.channelId,
        userId: message.userId,
        platform: bot.platform,
        botId: bot.id,
      }).allowed,

    pipeline,

    adapters: {
      start: (spec, config, signal?: AbortSignal, instance?: string, scoped?: boolean) =>
        adapterRegistry.start(spec, config, signal, instance, scoped),
      list: () => adapterRegistry.list(),
      instanceOf: (platform: string, id: string) => adapterRegistry.instanceOf(platform, id),
      connections: () => adapterRegistry.connections(),
    },
    root: ROOT,

    outbound,
    ask: generate,

    listModels,
    defaultModel: () => defaultModel(ctx, { model: {} }),
    http: { body: readBody, raw: readRaw, query, send },
    media: createMediaAccess({ root: ROOT, use, config: getConfig }),
    identity: { owner: () => String(ownerId(cfg) || '') },
    personas: {
      list: listPersonas,
      read: readPersona,
      current: () => currentPersonaText(cfg.persona.current),
      look: (sessionId) => {
        const id = resolvePersonaId((sessionId && hub.personaOf(sessionId)) || personaNow(cfg))
        const references = id ? lookReferences(id, { lazy: true }) : []
        return {
          get image() {
            return references[0]?.image || null
          },
          references,
          appearance: id ? readLook(id).appearance : '',
        }
      },
    },
    getConfig,

    modules: undefined as unknown,
    dangerGuard: undefined as unknown,
    autotelicAudit: undefined as unknown,
    autotelicAuditOn: false,
  }
  const dialogue = createDialogue({
    authority: (session) => Math.min(session.authority,
      directory.authority({ platform: session.platform, botId: session.bot.id }, session)),
    isOwner: (session) =>
      session.authority === 5 &&
      directory.authority({ platform: session.platform, botId: session.bot.id }, session) === 5,
    tools: (where, options) => mods.chatTools(where, true, options),
    generate: (prompt, turn) =>
      generate({ ...prompt, module: 'chat', turn, observeChat: contextUsage.observe }),
  })
  mods = createModules({
    ctx,
    core,
    deliverModule,
    chatLog: createPluginJournal(engines.journalFor),
    isRunning: () => Boolean(runtime),
    getConfig,
    setConfig,
    logger,
    version: VERSION,
    builtins: BUILTINS,
    readGroups: canvasTree,
    writeGroups: canvasTree,
    insertInstance(request, reusable) {
      const { config, uuid } = commitNewInstance(request, reusable)
      cfg = config
      return uuid
    },
    copyGroup(request, catalog) {
      const { config, summary } = commitGroupClone(request, catalog)
      if (config) cfg = config
      return summary
    },
    personaMemoryRuntime,
    initialServices: {
      filter,
      dialogue,
      'room-timeline': engines.timeline,
      'identity-directory': directory,
      'bot-profiles': botProfiles,
      'log-stream': logger,
      'local-scripts': local,
    },
  })
  const mediaServices = localMediaServices(local, getConfig)
  function refreshLocalServices() {
    for (const { slot, name, service } of mediaServices) {
      const active = local.active(slot)
      cfg.local[slot] = active
      mods.services.setOverride(name, active ? service : null)
    }
  }
  onRunning(() => {
    refreshLocalServices()
    const off = local.watch(refreshLocalServices)
    return () => {
      off()
      for (const { name } of mediaServices) mods.services.setOverride(name, null)
    }
  })
  bridge = createBridge({
    ctx,
    getConfig,
    setConfig,
    hub,
    mods,
    log: logger.child('bridge'),
    version: String(VERSION),
    apiVersion: API_VERSION,
    overview: () => overview(),
    resolveBot: (id, platform) => botRegistry.get(id, platform),
  })
  core.bridge = bridge
  core.modules = mods
  const qqScans = qqScanSessions()
  const biliScans = qrSessions(startBiliQr, biliQrFailureMessage)
  const notRainMeow = createNotRainMeowController({
    apifox: (url, init) => {
      const http = mods.services.get('http')?.client?.('adapter-onebot', 'adapter-onebot')
      if (!http?.apifox) throw Error('请启用 HTTP 服务后重试')
      return http.apifox(url, init)
    },
    getGithubOptions: () => getConfig().github,
    log: logger.child('notrainmeow'),
  })
  const configuredConnections = registerConnectionRoutes({
    pairing,
    http,
    mods,
    adapterRegistry,
    botProfiles,
    getConfig,
    setConfig,
    qqScans,
    biliScans,
    notRainMeow,
    onReloadError: (error) => log.warn('重试平台连接失败', error.message),
  })
  mods.services.provide('bot-connections', {
    list: () => connectionRows(Boolean(cfg.enabled), configuredConnections()),
  })
  registerBootstrap({
    ctx,
    getConfig,
    connections: configuredConnections,
    getMessageStats: messageCounts.snapshot,
    mods,
    coreIsReady: () => panelCoreReady,
    http,
    bootId,
    VERSION,
    areModulesReady: () => modsReady,
    adapterRegistry,
  })

  panelCoreReady = true

  dangerGuard = createDangerGuard({
    getConfig,
    log: logger.child('危险命令'),
    deliver: (chatId, text) => hub.sendText(chatId, text),
    chatOfSession: (sessionId) => {
      try {
        return childGuard(sessionId)?.chatId || hub.chatOfSession?.(sessionId) || ''
      } catch (error) {
        return ''
      }
    },

    isOwnedSession: safeOwnedSession(
      typeof hub?.isOwnedSession === 'function'
        ? (sessionId) => Boolean(childGuard(sessionId)) || hub.isOwnedSession(sessionId)
        : null,
    ),
  })
  core.dangerGuard = dangerGuard
  approvalRelay = createApprovalRelay({
    getConfig,
    deliver: (chatId, text) => hub.sendText(chatId, text),
    chatOfSession: (id) => hub.chatOfSession(id),

    timeoutMs: (Number(getConfig().approvalTimeoutSec) || 300) * 1000,
    log,
  })
  onRunning(() => {
    let off = null
    try {
      off = ctx.on('approval/request', async (request, next) => {
        const exec = { ...request, name: request.toolName, arguments: request.arguments ?? request.toolArguments }
        const child = childGuard(request.agent?.session?.id)
        const outcome = await approvalRelay.onRequest(request, next)
        if (!String(outcome).startsWith('allowed')) return outcome
        if (child && child !== childGuard(request.agent?.session?.id)) return 'rejected'
        return toolDenial(hub, exec) ? 'rejected' : outcome
      })
    } catch (error) {
      log.debug('挂审批应答失败：', error.message)
    }
    return () => {
      try {
        if (typeof off === 'function') off()
      } catch (error) {}
    }
  }, 'aurabot: QQ 审批')
  onRunning(() => ctx.on('agent/created', ({ agent }) => {
    const sid = agent.session?.id ?? agent.id
    if (sid) childGuard(sid)?.prepare(agent)
  }), 'aurabot: 初始化委派工具')
  onRunning(() => ctx.on('agent/pre-step', ({ agent }, next) => {
    const sid = agent.session?.id ?? agent.id
    const child = childGuard(sid)
    if (!child && sid && hub.taskRoundState?.(sid) === 'stopped') return { kind: 'reject' }
    if (child && !child.prepare(agent)) return { kind: 'reject' }
    return next()
  }), 'aurabot: 委派任务权限')
  onRunning(() => {
    let off = null
    try {
      off = ctx.on('tools/pre-execute', (exec, next) => {
        const denied = toolDenial(hub, exec)
        if (denied) return { kind: 'deny', reason: denied }
        return dangerGuard.preExecute(exec, () => {
          const reason = toolDenial(hub, exec)
          return reason ? { kind: 'deny', reason } : next()
        })
      })
    } catch (error) {
      log.debug('挂危险命令确认失败：', error.message)
    }
    return () => {
      try {
        if (typeof off === 'function') off()
      } catch (error) {}
    }
  }, 'aurabot: 危险命令确认')

  if (typeof ctx.tools?.guard === 'function')
    onRunning(() => ctx.tools.guard(exec => toolDenial(hub, exec)), 'aurabot: 工具执行前复核')

  const autotelicAudit = createAuditor({
    dir: dataDir('modules-data', 'autotelic', 'audit'),
    chatOfSession: (sessionId) => {
      try {
        return hub.chatOfSession?.(sessionId) || ''
      } catch (error) {
        return ''
      }
    },
    isOwnedSession: safeOwnedSession(
      typeof hub?.isOwnedSession === 'function'
        ? (sessionId) => hub.isOwnedSession(sessionId)
        : null,
    ),

    ownRoot: dataDir('modules-data', 'autotelic'),
    log: logger.child('自驱审计'),
  })
  core.autotelicAuditOn = true
  mods.services.provide('autotelic-audit', autotelicAudit)
  mods.services.provide('session-authority', {
    read: directory.authority,
    isBot: directory.isBot,
    displayName: directory.displayName,
    accepts: (
      scope: { platform: string; botId: string },
      message: Parameters<typeof filter.accepts>[1],
    ) =>
      filter.accepts(
        { platform: scope.platform, id: scope.botId },
        message,
      ),
  })
  mods.services.provide('modules', {
    list: () => mods.summarizeModules().modules,
    sync: () => mods.sync(),
    status: () => mods.status(),
    dir: () => mods.dir(),
  })
  onRunning(() => {
    let off = null
    try {
      off = ctx.on('tools/pre-execute', (exec, next) => autotelicAudit.preExecute(exec, next))
    } catch (error) {
      log.debug('挂自驱审计失败：', error.message)
    }
    return () => {
      try {
        if (typeof off === 'function') off()
      } catch (error) {}
    }
  }, 'aurabot: 自驱审计（工具意图）')
  ctx.effect(() => {
    try {
      core.autotelicAudit = autotelicAudit
    } catch {}
    return () => {
      autotelicAudit.dispose().catch(() => {})
    }
  }, 'aurabot: 自驱审计（卸载冲账）')

  const community = createCommunity({
    mods,
    getConfig,
    setConfig,
    log: logger.child('modules'),
    version: VERSION,
    httpTransport: () =>
      mods.services.get('http')?.transport?.('market', 'market', '模块市场') ?? {
        fetcher: fetch,
        mirrors: proxyOptions(getConfig().github),
      },
  })
  onRunning(() => mods.listen('bot/online', () => flushOutbox()))
  onRunning(() => botRegistry.on('online', bot => {
    if (modsReady) engines.restoreTasks(bot)
  }))
  onRunning(() => mods.listen('module/start', (id, key) => {
    if (modsReady && id === 'chat') engines.restoreTasks(undefined, key)
  }))
  async function restorePending(signal: AbortSignal) {
    const left = []
    for (const id of pendingModules()) {
      if (signal.aborted) return
      const r = (await community.install(id)) as { ok?: boolean; message?: string }
      if (!r.ok && !/自己的文件夹/.test(r.message)) {
        left.push(id)
        log.warn(`恢复模块「${id}」没装上，下次启动再试：`, r.message)
      }
    }
    if (!signal.aborted) setPendingModules(left)
  }

  async function startRuntime() {
    if (unloaded || runtime) return
    if (!cfg.enabled) {
      await mods.sync()
      modsReady = true
      return
    }
    const current = new AbortController()
    runtime = current
    modsReady = false
    try {
      servicesRuntime.start()
      await mods.boot()
    } catch (error) {
      await stopRuntime()
      throw error
    }
    if (current.signal.aborted) return
    modsReady = true
    if (!underTest()) void warmFont(current.signal)
    engines.restoreTasks()
    wirePolicySources()
    bridge.refresh()
    if (cfg.debug)
      hub.ensureDebugSession().catch((error) => log.warn('建调试会话失败：', error.message))
    void restorePending(current.signal).catch((error) => log.warn('恢复模块失败：', error.message))
  }

  function releaseEffects() {
    runtime?.abort()
    runtime = undefined
    return servicesRuntime.stop()
  }
  onRunning(() => {
    backup?.scheduleRemoteBackup()
    return () => backup?.dispose()
  }, '远程备份')
  onRunning(() => () => qqScans.dispose(), 'QQ 登录')
  onRunning(() => () => biliScans.dispose(), 'B站登录')
  onRunning(() => () => notRainMeow.dispose(), 'NotRainMeow')
  onRunning(() => () => stopNotRainMeowDaemon(), 'NotRainMeow 守护进程')
  onRunning(() => () => noticeRelay.clear(), '推送通知')
  onRunning(() => () => dangerGuard.clear(), '指令确认')
  onRunning(() => () => approvalRelay.clear(), '审批')
  function stopRuntime() {
    const released = releaseEffects()
    mods.stopDisabled()
    hub.dispose()
    bridge.refresh()
    modelCache = null
    resetModelAvailability(ctx)
    modsReady = true
    return Promise.allSettled([released, adapterRegistry.stopAll(), autotelicAudit.dispose()])
  }

  const {
    relay: noticeRelay,
    workspaceList,
    notifyApproval,
    noticeQuestion,
  } = registerNoticeHandling({ ctx, getConfig, log, hub, approvalRelay })

  onRunning(() => {
    const off = ctx.on('session/event', (session, event) => {
      let enriched = event
      try {
        if (
          (event?.type === 'assistant/message' || event?.type === 'assistant/attempt') &&
          /^(group|channel|private):/.test(hub.chatOfSession(session.id))
        ) {
          const parts = contextUsage.settle(session, event)
          if (parts) enriched = { ...event, parts }
        } else if (event?.type === 'tool/call' && typeof event.data?.name === 'string') {
          const owner = mods.toolOwner(event.data.name)
          if (owner) enriched = { ...event, owner }
        }
      } catch (error) {
        log.warn('会话用量归类失败：', error.message)
      }
      try {
        hub.onSessionEvent(session, enriched)
      } catch (error) {
        log.warn('会话事件处理出错：', error.message)
      }

      try {
        autotelicAudit.onSessionEvent(session, event)
      } catch (error) {
        log.debug?.('自驱审计补记失败：', error.message)
      }

      if (event && event.type === 'approval/asked') notifyApproval(session, event, runtime?.signal)

      if (event && event.type === 'approval/decided') {
        try {
          noticeRelay?.cancel(String(event.data?.id || ''))
        } catch (error) {}
      }

      if (event && (event.type === 'tool/call' || event.type === 'tool/result'))
        noticeQuestion(session, event)
    })
    return () => {
      try {
        if (typeof off === 'function') off()
      } catch (error) {}
    }
  }, 'aurabot: 盯会话')

  ctx.effect(
    () => () => {
      unloaded = true
      const released = releaseEffects()
      noticeRelay.dispose()
      dangerGuard?.dispose()
      approvalRelay?.dispose()
      closeQuoteHistory()
      messageCounts.stats.save(true)
      messageCounts.activity.flush()
      directory.close()
      hub.dispose()
      const usageClosed = closeUsage()
      bridge.dispose()
      return Promise.all([released, usageClosed, mods.shutdown()])
    },
    'aurabot: 收尾',
  )

  async function overview(includeDiagnostics = true) {
    const memory = use('memory')
    const connections = connectionRows(Boolean(cfg.enabled), configuredConnections())
    const moodState = use('mood')?.state?.() ?? {
      value: 0,
      label: '心情模块关着',
      reason: '',
      history: [],
    }
    const { history: _moodHistory, ...moodSummary } = moodState
    const moodBots = use('mood')?.listBots?.(connections) ?? []
    return {
      ok: true,
      version: VERSION,
      serverTimeZone,
      serverTime: Date.now(),
      sourceCheckout: process.env.AURABOT_DEV === '1',
      startedAt: STARTED_AT,
      apiVersion: API_VERSION,
      config: publicConfig(cfg, mods?.fields),
      connections,
      faceMaps: adapterRegistry
        .connections()
        .filter(
          (row) =>
            row.status === 'online' && mods?.services.has(faceService(row.platform, row.instance)),
        )
        .map((row) => {
          const [moduleId, instance] = row.instance.split('@')
          return {
            label: row.nickname || row.selfId || row.id,
            platform: row.platform,
            route: '/ext/' + moduleId + (instance ? '/i/' + instance : '') + '/faces',
          }
        }),
      problem: connectionProblem(),
      stats: { ...messageCounts.snapshot(), errors: hub.stats().errors || 0 },

      mood: moodSummary,
      moodBots,
      stickers: { count: use('stickers')?.count?.() ?? 0 },

      speakUp: use('purpose')?.state?.() ?? { count: 0 },
      purpose: purposeOverview(),
      memory: { lastConsolidate: memory?.lastConsolidate?.() ?? 0 },
      avatar: avatarInfo(),
      voice: { edgeInstalled: use('voice')?.edgeInstalled?.() ?? false },
      ...(includeDiagnostics && { song: use('song')?.status?.() ?? null }),
      sessions: hub.sessions(),
      ...(includeDiagnostics && { chatInstanceSessions: engines.instanceSessions() }),
      sessionHealth: hub.sessionHealth(),
      workspaceDir: workspaceDirOf(cfg),
      workspaceReal: realWorkspace(workspaceDirOf(cfg)),
      personas: listPersonas(),
      persona: {
        current: cfg.persona.current,
      },
      modules: mods.status(),
      bridge: {
        dshTools: cfg.bridge.dshTools,
        http: cfg.bridge.http,
        hasToken: Boolean(cfg.bridge.token),
        tools: bridge.deniedTools(),
        toolsService: Boolean(ctx.get?.('tools')),
      },
    }
  }

  const HEX_RE = /[0-9a-f]{32,}/gi
  function redactTokens(value) {
    const walk = (v) =>
      typeof v === 'string'
        ? v.replace(HEX_RE, (m) => '（已脱敏…' + m.slice(-4) + '）')
        : Array.isArray(v)
          ? v.map(walk)
          : v && typeof v === 'object'
            ? Object.fromEntries(
                Object.entries(v).map(([k, x]) =>
                  /token|secret/i.test(k) && typeof x === 'string' && x
                    ? [k, '（已脱敏…' + String(x).slice(-4) + '）']
                    : [k, walk(x)],
                ),
              )
            : v
    return walk(value)
  }

  function purposeOverview(target?: import('../../src/core/pipeline/target.ts').Target) {
    const pu = use('purpose')
    const account = target && pu?.settings?.(target)
    const ext: Record<string, any> = account ?? ((cfg.ext && cfg.ext.purpose) || {})
    const sp: Record<string, any> = account ?? cfg.speakUp ?? {}

    const awakeFrom = Number.isFinite(ext.awakeFrom)
      ? ext.awakeFrom
      : Number.isFinite(sp.awakeFrom)
        ? sp.awakeFrom
        : 8
    const awakeTo = Number.isFinite(ext.awakeTo)
      ? ext.awakeTo
      : Number.isFinite(sp.awakeTo)
        ? sp.awakeTo
        : 23
    const quiet = quietWindowOf(awakeFrom, awakeTo)
    const state = pu?.state?.(target)
    return {
      available: typeof pu?.status === 'function',
      enabled: target ? Boolean(account?.enabled) : Boolean(pu),
      targets: pu?.targets?.() ?? [],
      status: pu?.status?.(target) ?? null,
      count: state?.count ?? 0,
      reminders: state?.reminders ?? [],
      intentions: state?.intentions ?? [],
      pacing: ['conservative', 'default', 'active'].includes(ext.pacing) ? ext.pacing : 'default',
      scoringModel:
        ext.scoringModel && ext.scoringModel.provider && ext.scoringModel.model
          ? {
              provider: ext.scoringModel.provider,
              model: ext.scoringModel.model,
              reasoningEffort: ext.scoringModel.reasoningEffort || '',
            }
          : null,
      quietStart: quiet.quietStart,
      quietEnd: quiet.quietEnd,
      dailyMax: Number.isFinite(ext.maxPerDay)
        ? ext.maxPerDay
        : Number.isFinite(sp.maxPerDay)
          ? sp.maxPerDay
          : null,
      awakeFrom,
      awakeTo,
    }
  }

  route('/state', async () => overview())
  route('/panel/state', () => overview(false))

  route('/logs/tasks', () => ({ ok: true, tasks: mods.tasks() }))
  route('/usage', async (req) => {
    const { range, from, to } = query(req)
    try {
      return {
        ok: true,
        ...(await usageReport({ range, from, to })),
        latestContext: contextUsage.latest(),
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof RangeError ? error.message : '用量暂时无法读取',
      }
    }
  })
  let versionBusy = () => false
  const dataBusy = registerConfigRoutes({
    versionBusy: () => versionBusy(),
    listener: consoleListener(ctx, log),
    bootId,
    resetError,
    archiveSessions: async () => {
      await pauseSessionOpening(ctx)
      await archiveMappedSessions(
        ctx.workspaceRegistry || ctx.get('workspaceRegistry'),
        ctx.get('subagents'),
        {
          workspaceDirs: allWorkspaceDirsOf(getConfig()),
          workspaceTitles: [WORKSPACE_TITLE, TOOL_WORKSPACE_TITLE, 'Aurabot'],
        },
      )
    },
    resumeSessions: () => resumeSessionOpening(ctx),
    restart: typeof ctx.fiber?.restart === 'function' ? () => ctx.fiber.restart() : undefined,
    http,
    waitPlugins: () => pluginConfigApplied,
    getConfig,
    setConfig,
    mods,
    log,
    hub,
    overview: () => overview(false),
    connections: () => adapterRegistry.connections(),
  })

  route('/debug/session', async () => {
    try {
      return await hub.ensureDebugSession()
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  route('/debug/say', async (req) => {
    const b = await readBody(req)
    try {
      return await hub.debugSay(String(b.text || ''))
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  registerDebugRoutes(
    http,
    pipeline,
    adapterRegistry,
    dispatchInbound,
    () => getConfig().inboundAccess,
    (message) => log.error(message),
  )
  registerActivityRoutes({
    http,
    purposeOverview,
    getModels: () => modelCache,
    use,
    redactTokens,
    workspaceList,
    setConfig,
    getConfig,
    mods,
    log,
  })
  registerOutboundPolicyRoutes({ http, getConfig, setConfig, outbound, log })
  registerPermissionRoutes({
    http,
    logger,
    pipeline,
    directory,
    getConfig,
    setConfig,
    bots: botRegistry,
  })
  const checkUpdate = registerUpdateRoutes({ PKG, log, getConfig, http, ROOT, VERSION })
  const { connectionProblem } = registerDiagnostics({
    resetCounters: async (account) => {
      const single = !configuredConnections().some(
        (row) =>
          row.instance !== sandboxAdapterId &&
          row.platform !== 'sandbox' &&
          (row.platform !== account.platform || row.id !== account.botId),
      )
      const keys = resetKeys(account, single)
      if (!(await resetUsage(keys))) return false
      contextUsage.reset(keys)
      return true
    },
    http,
    getConfig,
    connections: () => adapterRegistry.connections(),
    mods,
    hub,
  })

  const openFolder = (dir) => {
    mkdirSync(dir, { recursive: true })
    const opener =
      process.platform === 'win32'
        ? 'explorer.exe'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'

    return new Promise((resolve) => {
      const child = spawn(opener, [resolvePath(dir)], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
      child.once('error', (error) =>
        resolve({ ok: false, message: `打不开文件夹：${dir}（${error.message}）` }),
      )
      child.once('spawn', () => {
        child.unref()
        resolve({ ok: true, message: `已请求打开 ${dir}` })
      })
    })
  }
  versionBusy = registerV1Migration({
    pluginCheck: () => {
      if (!modsReady) return { booting: true }
      if (!cfg.enabled || safeMode(cfg)) return {}
      const broken = mods.summarizeModules().modules.find(m =>
        m.enabled && /Cannot find module .*public-api\.[jt]s/i.test(m.error || ''))
      return broken ? { sdkError: broken.name || broken.id } : {}
    },
    openFolder,
    currentVersion: VERSION,
    checkUpdate,
    dataBusy,
    http,
    ctx,
    database: () => mods?.services.get('database'),
    local,
    use,
    connections: configuredConnections,
    getConfig,
    setConfig,
    hub,
    bridge,
  })
  registerPersonaRoutes({
    usesPersona: id => mods?.usesPersona(id) ?? false,
    http,
    ctx,
    generate,
    getConfig,
    bridge,
    hub,
    setConfig,
    log,
    community,
    openFolder,
  })

  route('/permissions/groups', async () => {
    const groups = await Promise.all(
      cfg.allow.groups.map(async (groupId) => ({ groupId, name: await hub.groupName(groupId) })),
    )
    return { ok: true, groups }
  })
  backup = registerBackups({
    database: () => mods?.services.get('database'),
    http,
    VERSION,
    getConfig,
    log,
    openFolder,
    isUnloaded: () => unloaded,
    setConfig,
  })
  registerLocalRoutes({ http, local, openFolder, getConfig })
  registerContributors({ http, log })
  registerModuleRoutes({
    waitPlugins: () => pluginConfigApplied,
    directory,
    bots: botRegistry,
    http,
    mods,
    getConfig,
    community,
    setConfig,
    log,
    openFolder,
    hub,
    pipeline,
  })
  registerBridgeRoutes({ http, getConfig, bridge })
  registerModelRoutes({ http, listModels, generate, getConfig, ctx })
  const { avatarInfo } = registerAvatarRoutes({ http, ROOT, log })
  const warmFont = registerFontRoute({
    http, log,
    getClient: async () => {
      if (!modsReady) await booted
      return mods.services.get('http')?.client?.('console', 'console')
    },
    lifetime: () => runtime?.signal,
  })

  const booted = startRuntime()
  log.info(
    `Aurabot v${VERSION} 已加载｜总开关 ${cfg.enabled ? '开' : '关'}｜工作区 ${workspaceDirOf(cfg)}`,
  )

  return {
    hub,
    bots: botRegistry,
    getConfig,
    setConfig,
    logger,
    modules: mods,
    bridge,
    ready: booted,
    get stickers() {
      return use('stickers')
    },
    get mood() {
      return use('mood')
    },
    get memory() {
      return use('memory')
    },
  }
}
