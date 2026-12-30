import { childGuard, toolDenial } from '../modules/chat/subagent/policy.ts'
import { waitForControl, workHeld } from '../modules/chat/subagent/work-control.ts'
import { dataDir } from '../../src/core/store/index.ts'
import { createCommunity } from '../../src/core/module/market/community.ts'
import { proxyOptions } from '../../src/core/config/github-mirrors.ts'
import { createApprovalRelay } from '../../src/security/approval.ts'
import { createDangerGuard, safeOwnedSession } from '../../src/security/danger.ts'
import { createAuditor } from '../modules/autotelic/index.ts'
import { VERSION } from './app-info.ts'
import type { AppEnvironment } from './environment.ts'
import type { AppMessaging } from './messaging.ts'
import type { AppPlugins } from './app-plugins.ts'

export function installGuards(
  environment: AppEnvironment,
  messaging: AppMessaging,
  plugins: AppPlugins,
) {
  const { ctx, logger, log, app, getConfig, filter, onRunning, setConfig } = environment
  const { directory } = messaging
  const { core } = plugins

  const { hub, mods } = app
  // Only skip interactive prompts for an authenticated live turn. Tool policy still runs.
  const trustedRequest = (id: string) => {
    if (!id) return false
    const child = childGuard(id)
    return child ? child.trusted?.() === true : hub.trustedTurn?.(id) === true
  }
  app.dangerGuard = createDangerGuard({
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
  core.dangerGuard = app.dangerGuard
  app.approvalRelay = createApprovalRelay({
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
        const id = request.agent?.session?.id
        const child = childGuard(id)
        if (workHeld(id) && !(await waitForControl(id, request.signal))) return 'rejected'
        if (trustedRequest(request.agent?.session?.id))
          return request.signal?.aborted || toolDenial(hub, exec) ? 'rejected' : 'allowed-once'
        const outcome = await app.approvalRelay.onRequest(request, next)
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
      off = ctx.on('tools/pre-execute', async (exec, next) => {
        const id = exec.agent?.session?.id ?? exec.agent?.id
        if (workHeld(id) && !(await waitForControl(id, exec.signal)))
          return { kind: 'deny', reason: '当前工作已中断' }
        const denied = toolDenial(hub, exec)
        if (denied) return { kind: 'deny', reason: denied }
        if (trustedRequest(exec.agent?.session?.id)) return next()
        return app.dangerGuard.preExecute(exec, () => {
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
    onRunning(
      () =>
        ctx.tools.guard((exec) =>
          workHeld(exec.agent?.session?.id ?? exec.agent?.id)
            ? '正在核实发起人的新要求，暂缓执行。'
            : toolDenial(hub, exec),
        ),
      'aurabot: 工具执行前复核',
    )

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
    isLevelZero: directory.isLevelZero,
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

  return { autotelicAudit, community }
}

export type AppGuards = ReturnType<typeof installGuards>
