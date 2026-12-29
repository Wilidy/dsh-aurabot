import { isDeepStrictEqual } from 'node:util'
import { processClock } from '../../src/core/support/time/time-zone.ts'
import { lifecycle } from './runtime/lifecycle.ts'
import { registerBackups } from './panel/system/backups.ts'
import { migrateBilibiliSessions } from './panel/platform/bilibili-session.ts'
import { randomUUID } from 'node:crypto'
import { loadConfig, commitConfig, ownerAuthorizationRevision } from '../../src/core/config/index.ts'
import { createLogger } from '../../src/core/support/log/logger.ts'
import { registerSecret } from '../../src/core/support/log/redact.ts'
import { createPersonaMemoryRuntime } from './runtime/persona-memory.ts'
import { roomOf } from '../../src/core/bot/room.ts'
import { chatPolicy } from '../../src/core/module/context/chat-policy.ts'
import { admitsLevelZero } from '../../src/core/config/permissions.ts'
import { createInboundFilter } from '../../src/chat/inbound/filter/global-access.ts'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { initUsage } from '../../src/core/llm/usage/usage.ts'
import {
  aurabotSystemPrompt,
  currentPersonaText,
  resolvePersonaId,
  rulesText,
  seedPersonas,
  personaNow,
} from '../../src/persona/personas.ts'
import { appearanceBlock } from '../../src/persona/persona-look.ts'
import { initialSwitches, restorePolicy } from '../../src/core/module/kernel/sources.ts'
import { captureSystemPrompt } from '../../src/security/leak-guard.ts'
import { resumeSessionOpening } from '../modules/chat/session/reset-guard.ts'
import { applyPendingReset, applyPendingRollback } from './backup/reset.ts'
import { applyPendingRestore } from './backup/backup.ts'
import { cleanText } from '../../src/core/support/util/text.ts'
import { setDownloadLimit, setLanFileDirectory, setSsrpMode } from '../../src/core/net/index.ts'
import { BUILTINS } from '../index.ts'
import { ensureDevBuild } from './support.ts'

export function createEnvironment(ctx, {
  startRuntime, stopRuntime, refreshLocalServices, selfIdOf,
}: {
  startRuntime: () => Promise<void>
  stopRuntime: () => Promise<unknown>
  refreshLocalServices: () => void
  selfIdOf: (id: string, platform: string) => string
}) {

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

  const app = {
    mods: null,
    bridge: null,
    hub: null,
    dangerGuard: null,
    approvalRelay: null,
    modelCache: null,
    runtime: undefined as AbortController | undefined,
    backup: undefined as ReturnType<typeof registerBackups> | undefined,
    panelCoreReady: false,
    modsReady: false,
    unloaded: false,
    pluginConfigApplied: Promise.resolve(),
    get cfg() { return cfg },
    set cfg(next) { cfg = next },
  }
  const getConfig = () => cfg
  const filter = createInboundFilter(() => cfg.inboundAccess, () => admitsLevelZero(cfg))

  const servicesRuntime = lifecycle((message, error) => log.warn(message, String(error)))
  const onRunning = servicesRuntime.register
  let switchRevision = 0
  const personaMemoryRuntime = createPersonaMemoryRuntime({
    getConfig,
    selfIdOf: (chatId) => {
      const room = roomOf(chatId)
      return room ? (selfIdOf(room.botId, room.platform) ?? '') : ''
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
  const setConfig = (next, seededPlugin?: string) => {
    const before = cfg

    cfg = commitConfig(migrateBilibiliSessions(next), before, app.mods?.isReusable)
    const changedAccess = [
      ['inboundAccess','会话准入'],['permissions','分级矩阵'],['accessRules','单项权限'],
      ['commandPolicies','频道指令'],['owners','主人与管理员'],['adapterRanges','适配器范围'],
    ].filter(([key]) => !isDeepStrictEqual(before[key], cfg[key])).map(([,title])=>title)
    if (changedAccess.length) logger.child('access').info('已更新 ' + changedAccess.join('、'))
    setTimeZone(cfg.timeZone)
    if (before.timeZone !== cfg.timeZone) app.mods?.rescheduleCron()
    app.hub?.recheckTasks?.()
    debugSwitch.on = cfg.ext?.logger?.debug === true
    secrets()
    if (!cfg.enabled || !before.enabled) {
      if (app.mods && before.enabled !== cfg.enabled) {
        const revision = ++switchRevision
        const enabling = cfg.enabled
        const stopped = enabling ? null : stopRuntime()
        app.pluginConfigApplied = app.pluginConfigApplied
          .then(async () => {
            if (stopped) await stopped
            if (app.unloaded) return
            if (!enabling) await app.mods.sync()
            else if (revision === switchRevision && cfg.enabled) await startRuntime()
          })
          .catch((error) => {
            log.warn('切换机器人总开关失败', error.message)
          })
      }
      return cfg
    }
    if (
      app.bridge &&
      (before.bridge.dshTools !== cfg.bridge.dshTools ||
        before.persona.current !== cfg.persona.current)
    )
      app.bridge.refresh()
    const globalChange = before.safeMode !== cfg.safeMode
    const moduleChanges = [
      ...new Set([...Object.keys(before.modules), ...Object.keys(cfg.modules)]),
    ].filter((id) => JSON.stringify(before.modules[id]) !== JSON.stringify(cfg.modules[id]))
    if (app.mods && (globalChange || moduleChanges.length)) app.mods.stopDisabled()
    if (app.mods && JSON.stringify(before.local) !== JSON.stringify(cfg.local)) refreshLocalServices()
    app.mods?.emit('config', cfg, before)

    if (app.mods && before !== cfg) {
      const current = app.runtime
      const after = cfg.ext
      const nextModules = cfg.modules
      app.pluginConfigApplied = app.pluginConfigApplied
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
              JSON.stringify(before.ext?.filter) !== JSON.stringify(after.filter)) await app.mods.refreshGroups()
          await app.mods.reloadOnConfigChange(prior, after)
          if (globalChange) await app.mods.sync()
          else if (moduleChanges.length) await app.mods.syncSelected(moduleChanges)
          if (!current.signal.aborted && cfg.enabled) app.hub?.remountAll()
        })
        .catch((error) => {
          log.warn('刷新插件配置失败', error.message)
        })
    }
    if (JSON.stringify(before.backup?.remote) !== JSON.stringify(cfg.backup?.remote))
      app.backup?.scheduleRemoteBackup()
    return cfg
  }
  secrets()
  seedPersonas(true)
  initUsage(() => app.mods?.services.get('database') ?? null)

  const variable = (n, fn) =>
    onRunning(
      () =>
        ctx.systemPrompt.variable(n, (...args) => captureSystemPrompt(n, cleanText(fn(...args)))),
      `aurabot: 变量 ${n}`,
    )
  const rulesOpts = (kind) => (app.mods ? { off: app.mods.builtinOff(), extra: app.mods.rules(kind) } : {})

  const rewrite = (event, text, ...args) => {
    const r = app.mods ? app.mods.filterSync(event, text, ...args) : text
    return typeof r === 'string' ? r : r === null ? '' : text
  }
  variable('aurabot_system', () => rewrite('system', aurabotSystemPrompt()))
  variable('aurabot_persona', () => {
    const policy = chatPolicy.getStore()
    if (policy ? !policy.personaInstance : !app.mods?.services.get('persona')) return ''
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

  return {
    ctx, resetError, logger, log, bootId, serverTimeZone, app, getConfig, filter, servicesRuntime,
    onRunning, personaMemoryRuntime, setConfig,
  }
}

export type AppEnvironment = ReturnType<typeof createEnvironment>
