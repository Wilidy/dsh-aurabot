import { recordHarnessSession } from '../session/ownership.ts'
import { openHarnessSession } from '../session/reset-guard.ts'
import { randomUUID } from 'node:crypto'
import { currentToolRequest } from './plugin-turn.ts'
import { guardChild, hostProgram, stopChildJobs, workerTool } from './policy.ts'
import { fullHost } from '../../../../src/core/config/permissions.ts'

export interface SubagentDeps {
  systemChatId?: (name: string) => string
  dsh: any
  getConfig: () => any
  agentFor: (chat: any) => Promise<{ agent: any }>
  assertActive: () => void
  capabilitiesOf: (moduleId: string) => string[]
  log: any
}

type RunSubagentTurnOptions = Partial<Record<'timeoutMs' | 'moduleId', any>>

export function createSubagent({
  systemChatId = (name) => `system:${name}`,
  dsh,
  getConfig,
  agentFor,
  assertActive,
  capabilitiesOf,
  log,
}: SubagentDeps) {
  async function parent() {
    const chat = {
      chatId: systemChatId('ext-subagent-parent'),
      kind: 'system',
      title: '子智能体调度',
    }
    const { agent } = await agentFor(chat)
    return agent
  }

  const active = new Map<AbortController, () => boolean>()
  let disposed = false
  function recheck() {
    for (const [controller, allowed] of active) {
      try {
        if (allowed()) continue
      } catch (error) {
        log.warn('无法复核插件委派权限', error.message)
      }
      controller.abort(Error('插件委派授权已失效，已停止任务'))
    }
  }

  function subagentFor(moduleId: string) {
    return (name: string, title: string, prompt: string, opts: any = {}) =>
      runSubagentTurn(name, title, prompt, { ...opts, moduleId })
  }

  async function runSubagentTurn(
    name: string,
    title: string,
    prompt: string,
    { timeoutMs = 600000, moduleId = '' }: RunSubagentTurnOptions = {},
  ) {
    assertActive()

    const caps = typeof capabilitiesOf === 'function' ? capabilitiesOf(moduleId) : []
    if (!moduleId || !Array.isArray(caps) || !caps.includes('plugin-internals')) {
      throw Object.assign(
        new Error(
          `模块「${moduleId || '未声明'}」没有 plugin-internals 能力，不能用子智能体委派（在 package.json 的 aurabot.capabilities 里声明）`,
        ),
        { code: 'CAPABILITY_REQUIRED' },
      )
    }
    const origin = currentToolRequest()
    const allowed = () => {
      const cfg = getConfig()
      return !disposed && cfg.enabled && fullHost(cfg) &&
        capabilitiesOf(moduleId)?.includes('plugin-internals') &&
        origin?.authorized() === true
    }
    if (!allowed()) {
      throw Object.assign(
        new Error(
          '插件委派需要本轮可核验的发起人及委派和本机权限',
        ),
        { code: 'OWNER_REQUIRED' },
      )
    }

    const dshService = (n: string) => {
      if (typeof dsh.get === 'function') {
        try {
          return dsh.get(n)
        } catch {}
      }
      try {
        return dsh[n]
      } catch {
        return null
      }
    }
    const subagents = dshService('subagents')
    if (!subagents || typeof subagents.startActivation !== 'function') {
      throw Object.assign(new Error('宿主没有 subagents 委派服务（需要较新的 DSH）'), {
        code: 'SUBAGENT_UNAVAILABLE',
      })
    }
    const parentAgentRef = await parent()
    assertActive()
    if (!allowed()) throw Error('委派授权已变化')
    const ac = new AbortController()
    active.set(ac, allowed)
    const childId = randomUUID()
    const visible = (tool: string) => !ac.signal.aborted && allowed() && (workerTool(tool) || hostProgram(tool))
    const guard = {
      chatId: '',
      visible,
      allow: visible,
      prepare: () => !ac.signal.aborted && allowed(),
    }
    const unregister = [guardChild(childId, guard)]
    const limit = Math.max(5000, Number(timeoutMs) || 600000)
    const timer = setTimeout(
      () => ac.abort(new Error(`子智能体超时（${Math.round(limit / 1000)} 秒）`)),
      limit,
    )
    let activation: any = null
    const timeout = new Promise<never>((_, reject) => {
      ac.signal.addEventListener('abort', () => reject(ac.signal.reason), { once: true })
    })
    async function release(child) {
      try { await child.dispose?.() } catch {
        if (child.childId) {
          try { subagents.interrupt?.(child.childId, { kind: 'user' }) } catch {}
        }
        log.warn('子智能体释放失败，已尝试中断')
      }
    }
    try {
      await openHarnessSession(dsh, async () => {
        if (!allowed()) throw Error('委派授权已变化')
        const request = {
          childId,
          prompt: [{ type: 'text', text: String(prompt) }],
          parent: parentAgentRef,
          agentPreset: 'aurabot-subagent',
        }
        const opening = subagents.startActivation({
          provider: 'spawn',
          label: String(title || name || '任务').slice(0, 80),
          ...request,
          request,
          signal: ac.signal,
          delivery: 'caller',
        })
        activation = await Promise.race([timeout, Promise.resolve(opening).then(child => {
          if (ac.signal.aborted) {
            void Promise.resolve(child.result).catch(() => {})
            void release(child)
            ac.signal.throwIfAborted()
          }
          return child
        })])
        if (activation.childId && activation.childId !== childId)
          unregister.push(guardChild(activation.childId, guard))
        if (activation.childId) recordHarnessSession(activation.childId)
      })
      const r = await Promise.race([timeout, activation.result])
      if (!allowed()) throw Error('委派授权已变化')
      if (r && r.error) throw new Error(`子智能体执行失败：${r.error}`)
      if (r && typeof r === 'object' && 'stopReason' in r && r.stopReason !== 'completed') {
        throw Object.assign(new Error('子智能体没有正常完成'), { code: 'SUBAGENT_INCOMPLETE' })
      }

      const collect = (v: any, out: string[] = []): string[] => {
        if (v == null || out.length >= 200) return out
        if (typeof v === 'string') {
          if (v.trim()) out.push(v)
          return out
        }
        if (Array.isArray(v)) {
          if (v.some((block) => block && (block.type === 'tool-call' || block.type === 'tool_use')))
            return out
          for (const x of v) collect(x, out)
          return out
        }
        if (typeof v === 'object') {
          if ('type' in v) {
            if (v.type === 'text' && typeof v.text === 'string') collect(v.text, out)
          } else if (typeof v.text === 'string') collect(v.text, out)
          else
            for (const k of ['content', 'output', 'summary', 'message', 'result'])
              if (k in v) collect(v[k], out)
        }
        return out
      }
      const parts = collect(r)
      if (!parts.length)
        throw Object.assign(new Error('子智能体没有可用的最终文字'), {
          code: 'SUBAGENT_EMPTY_OUTPUT',
        })
      return parts[parts.length - 1]
    } finally {
      active.delete(ac)
      for (const off of unregister) off()
      clearTimeout(timer)
      stopChildJobs(dsh, activation?.childId || childId, log)
      if (activation) {
        if (ac.signal.aborted && activation.childId) {
          try { subagents.interrupt?.(activation.childId, { kind: 'user' }) } catch {}
        }
        void release(activation)
      }
    }
  }

  return { subagentFor, runSubagentTurn, recheck, dispose() { disposed = true; recheck() } }
}
