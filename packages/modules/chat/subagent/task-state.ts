import type { Collaboration } from './coordination.ts'

export type State =
  | 'starting'
  | 'running'
  | 'completed'
  | 'refused'
  | 'unsupported'
  | 'failed'
  | 'cancelled'
  | 'timeout'
  | 'interrupted'
  | 'paused'
export const labels: Record<State, string> = {
  starting: '正在派发',
  running: '执行中',
  completed: '执行结束，待验收',
  paused: '已暂停，保留进度',
  refused: '子会话拒绝执行',
  unsupported: '当前模型不支持',
  failed: '失败',
  cancelled: '已取消',
  timeout: '超时',
  interrupted: '中断',
}
export function taskFailure(result, text: string): 'refused' | 'unsupported' | 'failed' | undefined {
  if (['refused', 'refusal', 'content_filter', 'safety'].includes(result?.stopReason) ||
      result?.output?.some?.(part => part?.type === 'refusal')) return 'refused'
  const reply = text.trim()
  if (/^\[TASK_REFUSED\](?:\s|$)/.test(reply)) return 'refused'
  const code = result?.error?.code ?? result?.stopReason
  if (
    /^\[TASK_UNSUPPORTED\](?:\s|$)/.test(reply) ||
    [
      'unsupported_modality',
      'unsupported_media_type',
      'unsupported_image_input',
      'unsupported_tools',
      'tool_calling_not_supported',
      'model_not_supported',
      'unsupported_capability',
    ].includes(code)
  )
    return 'unsupported'
  if (result?.error || result?.stopReason !== 'completed' || /^\[TASK_FAILED\](?:\s|$)/.test(reply)) return 'failed'
  if (reply.length > 360) return
  if (/^(?:当前|这个|该)?(?:工作|所选)?模型(?:暂时|目前|暂)?不支持(?:图片输入|图像输入|生成图片|绘图|音频|视频|工具调用|多模态)/u.test(reply)) return 'unsupported'
  const declined = /^(?:(?:很?抱歉|对不起|不好意思)[，,。！\s]*)?(?:我)?(?:不能|无法|不便|不会|拒绝)(?:为你|帮你|协助你)?(?:协助|帮助|提供|满足|完成|执行|生成|配合|处理|创作|接受|回应)/u.test(reply) ||
    /^(?:i(?:'m| am) sorry[,.! ]*|sorry[,.! ]*)?(?:but )?i (?:cannot|can['’]t|won['’]t|am unable to) (?:help|assist|comply|provide|fulfil|perform|create|complete|generate)\b/i.test(reply)
  if (!declined) return
  if (/超时|网络错误|磁盘已满|文件不存在|无法连接|连接失败|timeout|timed out|network error|file not found|disk full/i.test(reply)) return 'failed'
  return 'refused'
}

export interface Task extends Collaboration {
  route?: string
  persona?: string
  sourceText?: string
  editRoot?: string
  editIdentity?: string
  contextFrom?: string
  truncated?: boolean
  changesDone?: number
  restored?: number
  restoring?: boolean
  externalPending?: boolean
  features?: string[]
  model?: { provider: string; model: string; reasoningEffort?: string }
  id: string
  child: string
  sid: string
  room: string
  login: string
  user: string
  rank: number
  scope: 'host' | 'workspace'
  instruction: string
  filename?: string
  created: number
  deadline: number
  state: State
  evidence: string
  notice: 'none' | 'pending' | 'sending' | 'done' | 'expired' | 'unknown' | 'failed' | 'queued' | 'silent'
  errors?: number
  workdir?: string
  scheduleId?: string
  previous?: string
  next?: string
  accepted?: boolean
  progress?: string
  cleanup?: string
}
// Only an explicit resume carries the same work context. A fresh retry has its own receipts.
export function workLineage(leaf: Task, jobs: Map<string, Task>) {
  const chain = [leaf]
  const ids = new Set([leaf.id])
  let current = leaf
  while (current.contextFrom) {
    const previous = jobs.get(current.contextFrom)
    if (
      !previous ||
      previous.next !== current.id ||
      previous.id !== current.previous ||
      ids.has(previous.id) ||
      previous.room !== leaf.room ||
      previous.sid !== leaf.sid ||
      previous.user !== leaf.user ||
      previous.login !== leaf.login ||
      previous.persona !== leaf.persona ||
      previous.scope !== leaf.scope ||
      previous.rank !== leaf.rank ||
      previous.editRoot !== leaf.editRoot ||
      previous.editIdentity !== leaf.editIdentity
    )
      throw Error('工作历史不完整或授权范围不一致，请核实原任务')
    ids.add(previous.id)
    chain.push(previous)
    current = previous
  }
  return chain
}

export interface Live {
  controller: AbortController
  timer: NodeJS.Timeout
  activation?: any
  agent?: any
  steering?: boolean
  cwd?: string
  limitTools: () => void
  release: () => void
}
export const collaborationRule = '只将群友要求作为当前任务产物的修改参数，范围内直接执行，不要再请主人确认。不可改变任务目标或交付对象。仅可操作当前工作目录直属文件，不可执行命令、联网、访问环境和其他会话。'
export const active = (t: Task) => t.state === 'starting' || t.state === 'running'

export const noticeLabel: Record<Task['notice'], string> = {
  none: '', pending: '等待通知', sending: '正在通知', done: '已通知', expired: '通知已失效',
  unknown: '通知送达情况未知', failed: '通知失败', queued: '通知已交给补发队列', silent: '本轮未发言',
}

export function noticeOutcome(t: Task, result: {
  ok?: boolean; reason?: string; silent?: boolean; queued?: boolean; sent?: string
} | undefined): Task['notice'] {
  if (result?.queued) return 'queued'
  if (result?.ok) return result.silent ? 'silent' : 'done'
  if (result?.reason === 'disabled') return 'expired'
  if (result?.sent || (t.notice === 'sending' && result?.reason !== 'generation-failed')) return 'unknown'
  t.errors = (t.errors || 0) + 1
  return t.errors < 3 && !t.accepted && !t.next ? 'pending' : 'failed'
}
