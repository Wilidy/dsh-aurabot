const taskName = 'aura-tool-task'
const launches = new Set(['start', 'resume', 'retry', 'rework'])
const refuse = (message: string) => ({ ok: false, message })
const stopHint = '本轮到此结束。直接回复处理结果，不再派遣、查询状态或调用其他工具。'

function failureReason(message: string) {
  if (message?.includes('宿主不支持独立子会话')) return 'DSH 子智能体服务不可用，未启动任务。'
  if (message?.includes('任务记录')) return '任务记录读写异常，请主人检查聊天模块日志。'
  if (message?.includes('并发任务已满')) return '并发任务已满，请稍后再试。'
  if (/发起人|平台请求|文字指令/.test(message)) return '无法核验发起人，请单独发一条文字指令。'
  if (/权限|授权/.test(message)) return '当前没有这项任务的执行权限。'
  return '这次任务操作未成功。'
}

function stop(st, guard, agent, log) {
  if (st.taskRound !== guard || guard.stopped) return
  guard.stopped = true
  log.warn('检测到委派工具循环，停止主会话本轮生成', guard.reason)
  try {
    void Promise.resolve(agent?.cancel?.({ kind: 'user' })).catch(() => {})
  } catch {}
}

export function taskStep(st, agent, log) {
  const g = st.taskRound
  if (g?.closed && ++g.steps >= 2) stop(st, g, agent, log)
  return Boolean(g?.stopped)
}

export async function runTaskBound(st, agent, name, args, execute, log) {
  if (!st) return execute()
  if (!st.taskRound && name !== taskName) return execute()
  const g = st.taskRound ??= { queries: new Set(), steps: 0, blocked: 0 }
  const close = (reason, reply) => {
    g.closed = true
    g.reason = reason
    g.reply = reply
  }
  if (g.closed) {
    if (++g.blocked >= 2) stop(st, g, agent, log)
    return refuse(stopHint)
  }
  if (g.pending) return refuse('已有任务调用正在处理，不要并行提交或轮询。')
  if (name !== taskName) return execute()
  const action = String(args?.action || '')
  if (action === 'status' || action === 'detail') {
    const id = action + ':' + String(args?.id || '')
    if (g.queries.has(id) || (action === 'status' && g.queries.has('status:')) || g.queries.size >= 3) {
      close('重复查询', '本轮已查过任务状态，已停止重复查询。')
      return refuse('本轮已查询，请使用已有结果。' + stopHint)
    }
    g.queries.add(id)
  }
  g.pending = true
  try {
    const result = await execute()
    if (result?.ok === false) {
      const reason = failureReason(result.message)
      close(reason, reason + '已停止重复尝试。')
      return refuse(result.message + ' ' + stopHint)
    }
    if (launches.has(action)) {
      close('已接单', '后台任务已接单，完成后会通知你。')
    }
    return result
  } catch {
    close('任务调用异常', '无法确认任务操作结果，已停止重复尝试。')
    return refuse(g.reply + stopHint)
  } finally {
    g.pending = false
  }
}
