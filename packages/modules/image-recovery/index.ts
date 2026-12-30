import { imageTargets } from '../../../src/core/message/media/offload.ts'
import { roomOf } from '../../../src/core/bot/room.ts'

export { imageTargets }

export function isImageRejection(event) {
  const reason = event?.data?.reason
  if (event?.type !== 'turn/end' || reason?.kind !== 'error') return false
  const error = reason.error || reason.failure
  if (error?.code !== 'PI_AI_ERROR') return false
  const message = error.message || ''
  return (
    /\bthe content of image_url\.url field is unsafe\b/i.test(message) ||
    (/\binput new_sensitive\b/i.test(message) &&
      /\bimage is sensitive\b/i.test(message) &&
      /\(1026\)/.test(message))
  )
}

export function lastImageRejection(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'turn/start') return null
    if (e.type === 'turn/end') return isImageRejection(e) ? e : null
  }
  return null
}

export const name = '图片上下文恢复'
export const usage = '旧图片被模型服务拒绝时，机器人会保留文字历史，让当前会话可以继续。'

export const version = '1.0.1'

export const description = '旧图片被上游拒绝后保留文字历史，避免后续聊天一直无回复'

export function apply(ctx, config) {
  const query = ctx.harness.get('sessionQuery')
  if (typeof query?.observeSession !== 'function') {
    ctx.logger.warn('当前 DSH 缺少会话观察接口，图片上下文恢复未启用。')
    return {}
  }
  let recovered = 0,
    omitted = 0
  const pending = new Map()
  const owned = (session) => Boolean(roomOf(ctx.chat.chatOfSession(session.id)))
  async function recover(session, job) {
    const lease = await query.observeSession(session.id, { projectionMode: 'none' })
    try {
      if (
        !ctx.scope.isActive ||
        !owned(session) ||
        ctx.harness.sessions.get(session.id) !== session
      )
        return
      const failure = job.event || lastImageRejection(lease.events)
      if (!failure || !isImageRejection(failure)) return
      const targets = imageTargets(session, lease.events, failure.seq)
      if (!targets.length) return
      session.append('image/offload', { targets })
      const count = targets.reduce((n, t) => n + t.imageIndexes.length, 0)
      recovered++
      omitted += count
      ctx.logger.info(
        `图片输入被拒绝，已让 ${count} 张历史图片退出后续请求；文字与原图保留，本轮不重试。`,
      )
      await ctx.harness.sessions.flush(session)
    } finally {
      lease[Symbol.dispose]()
    }
  }
  function schedule(session, event?) {
    if (!ctx.scope.isActive || !owned(session)) return
    const existing = pending.get(session.id)
    if (existing) {
      if (event) existing.event = event
      return
    }
    const job = { event }
    pending.set(session.id, job)
    const run = async () => {
      let seen
      do {
        seen = job.event
        await recover(session, job)
      } while (ctx.scope.isActive && job.event !== seen)
    }
    run()
      .catch(() => {
        if (ctx.scope.isActive) ctx.logger.warn('历史图片恢复未完成；保留原会话，未重发请求。')
      })
      .finally(() => pending.delete(session.id))
  }
  const off = ctx.harness.on('session/event', (session, event) => {
    if (isImageRejection(event)) schedule(session, event)
  })

  const offCreated = ctx.harness.on('session/created', (session) => schedule(session))
  ctx.on('dispose', () => {
    off()
    offCreated()
  })
  for (const [chatId, entry] of Object.entries(ctx.chat.sessions()) as Array<[string, any]>) {
    if (!roomOf(chatId)) continue
    const session = ctx.harness.sessions.get(entry.sessionId)
    if (session) schedule(session)
  }
  return { status: () => ({ recovered, omitted, pending: pending.size }) }
}
