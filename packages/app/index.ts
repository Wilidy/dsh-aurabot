import { stopNotRainMeowDaemon } from '../adapters/qq/onebot-v11/src/notrainmeow.ts'
import { childGuard } from '../modules/chat/subagent/policy.ts'
import { registerNoticeHandling } from './panel/platform/notifications.ts'
import { acquireInstance } from '../../src/core/runtime/instance.ts'
import { needsStorageSetup } from '../../src/core/store/storage-setup.ts'
import { controlRoot, saveDirectory, savedDirectory } from '../../src/core/store/version-root.ts'
import { registerStorageSetup } from './storage-setup.ts'
import { workspaceRootOf } from '../../src/core/config/workspace.ts'
import { resetModelAvailability } from '../../src/core/llm/availability.ts'
import { closeUsage } from '../../src/core/llm/usage/usage.ts'
import { pendingModules, setPendingModules } from './backup/backup.ts'
import { underTest } from './support.ts'
import { VERSION } from './app-info.ts'
import { createEnvironment } from './environment.ts'
import { createMessaging } from './messaging.ts'
import { createAppPlugins } from './app-plugins.ts'
import { installGuards } from './app-guards.ts'
import { registerPanel } from './panel-routes.ts'

export const name = 'aurabot'
export const inject = [
  'agents',
  'sessions',
  'webServer',
  'workspaceRegistry',
  'attachments',
  'systemPrompt',
  'tools',
  'llm',
]

export function apply(ctx) {
  const release = acquireInstance()
  let releaseData: () => void
  const lockData = (base: string) => {
    if (base && base !== controlRoot()) releaseData = acquireInstance('runtime', base)
  }
  const close = () => {
    releaseData?.()
    release()
  }
  try {
    ctx.effect(() => close, 'aurabot: 运行实例')
    if (!needsStorageSetup()) {
      if (!process.env.AURABOT_DATA_DIR) lockData(savedDirectory())
      return startAuraBot(ctx)
    }
    // 宿主必须先能提供 WebUI，不能让 ready 等待用户操作。
    const handle = { ready: Promise.resolve() } as ReturnType<typeof startAuraBot>
    registerStorageSetup(ctx, (base, dispose) => {
      lockData(base)
      try {
        saveDirectory(base)
      } catch (error) {
        releaseData?.()
        throw error
      }
      dispose()
      try {
        Object.defineProperties(handle, Object.getOwnPropertyDescriptors(startAuraBot(ctx)))
      } catch (error) {
        ctx.logger.error('AuraBot 初始化失败：' + error.message)
        throw Error('位置已保存，但初始化未完成。请检查日志后重启 AuraBot。', { cause: error })
      }
    })
    return handle
  } catch (error) {
    close()
    throw error
  }
}

function startAuraBot(ctx) {
  const environment = createEnvironment(ctx, {
    startRuntime,
    stopRuntime,
    refreshLocalServices: () => plugins.refreshLocalServices(),
    selfIdOf: (id, platform) => messaging.botRegistry.get(id, platform)?.selfId,
  })
  const messaging = createMessaging(environment)
  const plugins = createAppPlugins(environment, messaging, () => panel.overview())
  const guards = installGuards(environment, messaging, plugins)
  const { mods, bridge, hub, dangerGuard, approvalRelay } = environment.app
  const { logger, log, app, getConfig, servicesRuntime, onRunning, setConfig } = environment
  const {
    messageCounts, directory, flushOutbox, botRegistry, adapterRegistry, closeQuoteHistory, use,
    engines, contextUsage, wirePolicySources,
  } = messaging
  const { qqScans, biliScans, notRainMeow } = plugins
  const { autotelicAudit, community } = guards

  onRunning(() => mods.listen('bot/online', () => flushOutbox()))
  onRunning(() => botRegistry.on('online', bot => {
    if (app.modsReady) engines.restoreTasks(bot)
  }))
  onRunning(() => mods.listen('module/start', (id, key) => {
    if (app.modsReady && id === 'chat') engines.restoreTasks(undefined, key)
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
    if (app.unloaded || app.runtime) return
    if (!app.cfg.enabled) {
      await mods.sync()
      app.modsReady = true
      return
    }
    const current = new AbortController()
    app.runtime = current
    app.modsReady = false
    try {
      servicesRuntime.start()
      await mods.boot()
    } catch (error) {
      await stopRuntime()
      throw error
    }
    if (current.signal.aborted) return
    app.modsReady = true
    if (!underTest()) void warmFont(current.signal)
    engines.restoreTasks()
    wirePolicySources()
    bridge.refresh()
    if (app.cfg.debug)
      hub.ensureDebugSession().catch((error) => log.warn('建调试会话失败：', error.message))
    void restorePending(current.signal).catch((error) => log.warn('恢复模块失败：', error.message))
  }

  function releaseEffects() {
    app.runtime?.abort()
    app.runtime = undefined
    return servicesRuntime.stop()
  }
  onRunning(() => {
    app.backup?.scheduleRemoteBackup()
    return () => app.backup?.dispose()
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
    app.modelCache = null
    resetModelAvailability(ctx)
    app.modsReady = true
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
        childGuard(session?.id)?.record?.(event)
        hub.onSessionEvent(session, enriched)
      } catch (error) {
        log.warn('会话事件处理出错：', error.message)
      }

      try {
        autotelicAudit.onSessionEvent(session, event)
      } catch (error) {
        log.debug?.('自驱审计补记失败：', error.message)
      }

      if (event && event.type === 'approval/asked') notifyApproval(session, event, app.runtime?.signal)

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
      app.unloaded = true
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

  const panel = registerPanel(environment, messaging, plugins, guards, workspaceList, () => booted)
  const { warmFont } = panel
  const booted = startRuntime()
  log.info(
    `Aurabot v${VERSION} 已加载｜总开关 ${app.cfg.enabled ? '开' : '关'}｜工作区 ${workspaceRootOf(app.cfg)}`,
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
