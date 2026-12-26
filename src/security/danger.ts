import { isOwnerRoom, ownerRoom } from '../core/config/owners.ts'
import { roomId } from '../core/bot/room.ts'
import { isDangerousCommand } from './command-risk.ts'

export { isDangerousCommand } from './command-risk.ts'

type CreateDangerGuardOptions = Partial<
  Record<'getConfig' | 'deliver' | 'chatOfSession' | 'isOwnedSession' | 'timeoutMs' | 'log', any>
>

const CONFIRM_RE = /^(确认|确认执行|同意|同意执行|允许|允许执行|可以|执行吧|放行|yes|y|ok)$/i
const CANCEL_RE = /^(取消|取消执行|拒绝|不要|不|不行|别|停|停手|拦下|no|n)$/i

export function safeOwnedSession(probe) {
  return (sessionId) => {
    if (typeof probe !== 'function') return true
    try {
      return probe(sessionId) !== false
    } catch (error) {
      return true
    }
  }
}

const clip = (text, n = 300) => (text.length > n ? text.slice(0, n) + '…' : text)

export function createDangerGuard({
  getConfig,
  deliver,
  chatOfSession,
  isOwnedSession,
  timeoutMs = 60_000,
  log,
}: CreateDangerGuardOptions = {}) {
  const pending = new Map()
  let disposed = false

  function cleanup(chatId, value) {
    const p = pending.get(chatId)
    if (!p) return false
    pending.delete(chatId)
    clearTimeout(p.timer)
    p.resolve(value)
    return true
  }

  async function preExecute(exec, next) {
    if (disposed) return { kind: 'deny', reason: '插件已卸载，取消旧工具调用。' }

    if (['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_agent'].includes(String(exec?.name || ''))) {
      const chatId = chatOfSession ? String(chatOfSession(exec.agent?.session?.id) || '') : ''
      if (chatId && !isOwnerRoom(getConfig?.() ?? {}, chatId)) {
        log?.warn?.(`已拦下 ${exec.name}（${chatId}）`)
        return { kind: 'deny', reason: '只有主人私聊才能创建成员。' }
      }
    }
    const cfg = getConfig() || {}
    if (!cfg.security || cfg.security.dangerConfirm !== true) return next()
    const tool = String((exec && exec.name) || '')
    if (tool !== 'bash' && tool !== 'pwsh') return next()
    const command = String((exec.arguments && exec.arguments.command) || '')
    const danger = isDangerousCommand(command)
    if (!danger) return next()
    const sessionId = exec.agent && exec.agent.session && exec.agent.session.id

    if (typeof isOwnedSession === 'function') {
      let owned = null

      try {
        owned = !!isOwnedSession(sessionId)
      } catch (error) {
        owned = null
      }
      if (owned === false) return next()
    }
    const chatId = chatOfSession ? String(chatOfSession(sessionId) || '') : ''
    const owner = ownerRoom(getConfig?.() ?? {})

    if (!chatId || !isOwnerRoom(getConfig?.() ?? {}, chatId)) {
      log?.warn?.(`危险命令已拦下（非主人私聊 ${chatId || '未知'}）：${clip(command, 120)}`)
      return {
        kind: 'deny',
        reason: `这条命令被安全策略拦下了（${danger.label}）：只有主人私聊里、并且经过主人确认才能执行。`,
      }
    }

    if (pending.has(chatId)) {
      return {
        kind: 'deny',
        reason: `上一条危险命令还在等主人确认（${danger.label}），这条先不执行。`,
      }
    }
    const seconds = Math.max(1, Math.round(timeoutMs / 1000))
    const question = [
      `⚠️ 危险命令确认（${danger.label}）`,
      clip(command, 260),
      `回复「确认」执行，回复「取消」拦下；${seconds} 秒内没回也会拦下。`,
    ].join('\n')
    let ok = false
    try {
      const asked: Promise<any> = new Promise((resolve) => {
        const timer = setTimeout(() => {
          cleanup(chatId, false)
          log?.warn?.(`危险命令确认超时，已拦下：${clip(command, 120)}`)
        }, timeoutMs)
        pending.set(chatId, { resolve, timer })
      })
      ;(async () => {
        try {
          await deliver(chatId, question)
        } catch (error) {
          log?.warn?.('危险命令确认消息没发出去：', error.message)
          cleanup(chatId, false)
        }
      })()
      ok = await asked
    } catch (error) {
      log?.warn?.('危险命令确认出错：', error.message)
      ok = false
    }
    if (ok && !disposed) {
      const nowCfg = getConfig() || {}
      const ownerNow = ownerRoom(nowCfg)
      if (nowCfg.security?.dangerConfirm !== true || ownerNow !== owner) {
        log?.warn?.(`危险命令确认已失效（开关或主人已变），拦下：${clip(command, 120)}`)
        return {
          kind: 'deny',
          reason: `危险命令确认已失效（${danger.label}）：确认开关或主人身份在执行前发生了变化，请重新发起。`,
        }
      }
      log?.info?.(`主人确认执行危险命令（${danger.label}）：${clip(command, 120)}`)
      return next()
    }
    log?.info?.(`主人没确认危险命令（${danger.label}），已拦下：${clip(command, 120)}`)
    return {
      kind: 'deny',
      reason: `危险命令被主人拦下了（${danger.label}）：主人没有回复「确认」。要执行的话，请主人在私聊里回复「确认」后再试；也可以换个安全的做法。`,
    }
  }

  function handleReply(chatId, userId, text) {
    if (!pending.has(String(chatId || ''))) return false

    const cfg = getConfig() || {}
    if (!cfg.security || cfg.security.dangerConfirm !== true) {
      cleanup(String(chatId), false)
      return false
    }
    if (!isOwnerRoom(cfg, chatId) || roomId(chatId) !== String(userId)) return false
    const t = String(text || '').trim()
    if (CONFIRM_RE.test(t)) return cleanup(String(chatId), true)
    if (CANCEL_RE.test(t)) return cleanup(String(chatId), false)
    return false
  }

  function clear() {
    for (const chatId of pending.keys()) cleanup(chatId, false)
  }
  return {
    preExecute,
    handleReply,
    clear,
    dispose() {
      disposed = true
      clear()
    },

    get pendingCount() {
      return pending.size
    },
  }
}
