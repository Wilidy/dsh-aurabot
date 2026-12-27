import { safeMode } from '../../src/core/runtime/safe-mode.ts'
import { registerUpdateRoutes } from './panel/system/update.ts'
import { registerDiagnostics } from './panel/platform/diagnostics.ts'
import { registerBackups } from './panel/system/backups.ts'
import { registerBetaResidue } from './panel/system/beta-residue.ts'
import { registerLocalRoutes } from './panel/system/local.ts'
import { faceService } from '../../src/core/message/media/sticker.ts'
import { connectionRows } from './panel/system/bootstrap.ts'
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
import { mkdirSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { spawn } from 'node:child_process'
import { publicConfig } from '../../src/core/config/index.ts'
import { quietWindowOf } from '../../src/core/support/time/time-window.ts'
import { workspaceLayout } from '../../src/core/config/workspace.ts'
import { realWorkspace } from '../../src/core/runtime/workspace-move.ts'
import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import { resetKeys } from '../../src/core/llm/usage/account.ts'
import { usageReport, resetUsage } from '../../src/core/llm/usage/usage.ts'
import { registerDebugRoutes } from './debug.ts'
import { listPersonas } from '../../src/persona/personas.ts'
import { API_VERSION } from '../../src/core/module/index.ts'
import { pauseSessionOpening, resumeSessionOpening } from '../modules/chat/session/reset-guard.ts'
import { archiveMappedSessions } from '../modules/chat/session/ownership.ts'
import { ROOT, PKG, VERSION, STARTED_AT } from './app-info.ts'
import type { AppEnvironment } from './environment.ts'
import type { AppMessaging } from './messaging.ts'
import type { AppPlugins } from './app-plugins.ts'
import type { AppGuards } from './app-guards.ts'

export function registerPanel(
  environment: AppEnvironment,
  messaging: AppMessaging,
  plugins: AppPlugins,
  guards: AppGuards,
  workspaceList: ReturnType<typeof registerNoticeHandling>['workspaceList'],
  ready: () => Promise<void>,
) {
  const {
    ctx, resetError, logger, log, bootId, serverTimeZone, app, getConfig, setConfig,
  } = environment
  const {
    messageCounts, directory, botRegistry, adapterRegistry, pipeline, dispatchInbound, local,
    listModels, use, generate, engines, contextUsage, http, outbound,
  } = messaging
  const { configuredConnections } = plugins
  const { community } = guards

  const { hub, mods, bridge } = app
  const { route, readBody, query } = http
  async function overview(includeDiagnostics = true) {
    const memory = use('memory')
    const { root, chat, tools } = workspaceLayout(app.cfg)
    const connections = connectionRows(Boolean(app.cfg.enabled), configuredConnections())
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
      config: publicConfig(app.cfg, mods?.fields),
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
      workspaceLayout: { root, chat, tools },
      workspaceDir: chat,
      workspaceReal: realWorkspace(chat),
      personas: listPersonas(),
      persona: {
        current: app.cfg.persona.current,
      },
      modules: mods.status(),
      bridge: {
        dshTools: app.cfg.bridge.dshTools,
        http: app.cfg.bridge.http,
        hasToken: Boolean(app.cfg.bridge.token),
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
    const ext: Record<string, any> = account ?? ((app.cfg.ext && app.cfg.ext.purpose) || {})
    const sp: Record<string, any> = account ?? app.cfg.speakUp ?? {}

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
        ...(await usageReport({
          range, from, to,
          nameOf: room => directory.displayName(room) ||
            (room.kind === 'private' ? directory.displayName({ ...room, kind: 'user' }) : ''),
        })),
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
    versionBusy: () => versionBusy() || !!app.backup?.restoreBusy?.(),
    listener: consoleListener(ctx, log),
    bootId,
    resetError,
    archiveSessions: async () => {
      await pauseSessionOpening(ctx)
      await archiveMappedSessions(
        ctx.workspaceRegistry || ctx.get('workspaceRegistry'),
        ctx.get('subagents'),
      )
    },
    resumeSessions: () => resumeSessionOpening(ctx),
    restart: typeof ctx.fiber?.restart === 'function' ? () => ctx.fiber.restart() : undefined,
    http,
    waitPlugins: () => app.pluginConfigApplied,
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
    getModels: () => app.modelCache,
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
      if (!app.modsReady) return { booting: true }
      if (!app.cfg.enabled || safeMode(app.cfg)) return {}
      const broken = mods.summarizeModules().modules.find(m =>
        m.enabled && /Cannot find module .*public-api\.[jt]s/i.test(m.error || ''))
      return broken ? { sdkError: broken.name || broken.id } : {}
    },
    openFolder,
    currentVersion: VERSION,
    checkUpdate,
    dataBusy: () => dataBusy() || !!app.backup?.restoreBusy?.(),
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
      app.cfg.allow.groups.map(async (groupId) => ({ groupId, name: await hub.groupName(groupId) })),
    )
    return { ok: true, groups }
  })
  app.backup = registerBackups({
    ctx,
    dataLocked: () => dataBusy() || versionBusy(),
    database: () => mods?.services.get('database'),
    http,
    VERSION,
    getConfig,
    log,
    openFolder,
    isUnloaded: () => app.unloaded,
    setConfig,
  })
  registerBetaResidue({
    http, ctx, getConfig, workspaceList,
    busy: () => app.unloaded || versionBusy() || dataBusy() || app.backup?.restoreBusy?.(),
  })
  registerLocalRoutes({ http, local, openFolder, getConfig })
  registerContributors({ http, log })
  registerModuleRoutes({
    waitPlugins: () => app.pluginConfigApplied,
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
      if (!app.modsReady) await ready()
      return mods.services.get('http')?.client?.('console', 'console')
    },
    lifetime: () => app.runtime?.signal,
  })

  return { overview, warmFont }
}
