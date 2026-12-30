import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

export const videoSheetName = (id: string, page: number) => 'aurabot-video-' + id + '-' + page + '.jpg'

// The native offload event only changes subsequent prompts. It does not remove
// stored messages, user attachments or the cache used by the zoom action.
export function videoImageTargets(session, events: any[], cutoff: number) {
  const visible = new Set(session.surface.nodes)
  const targets: { seq: number; imageIndexes: number[] }[] = []
  for (const event of events) {
    if (event.seq > cutoff || !visible.has(event.seq) ||
        !['user/message', 'tool/result'].includes(event.type)) continue
    const message = session.surface.deriveEventMessage(event)
    const imageIndexes: number[] = []
    let i = 0
    for (const block of message?.content || []) {
      if (block.type !== 'image') continue
      if (!block.offloaded && /^aurabot-video-[a-f0-9-]{36}-\d+\.jpg$/.test(block.attachment?.name || block.name || ''))
        imageIndexes.push(i)
      i++
    }
    if (imageIndexes.length) targets.push({ seq: event.seq, imageIndexes })
  }
  return targets
}

export function offloadVideoSheets(ctx: PluginContext) {
  const host = ctx.harness
  const query = host?.get?.('sessionQuery')
  if (!query?.observeSession || !host?.on || !ctx.chat?.chatOfSession) return
  const pending = new Map<string, number>()
  const owned = session => ctx.scope.isActive && host.sessions.get(session.id) === session &&
    ctx.chat.chatOfSession(session.id)
  const off = host.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' || event.data?.reason?.kind === 'error' || !owned(session)) return
    const busy = pending.has(session.id)
    pending.set(session.id, event.seq)
    if (busy) return
    const run = async () => {
      while (owned(session)) {
        const cutoff = pending.get(session.id)
        const lease = await query.observeSession(session.id, { projectionMode: 'none' })
        try {
          if (!owned(session)) return
          const targets = videoImageTargets(session, lease.events, cutoff)
          if (targets.length) {
            session.append('image/offload', { targets })
            await host.sessions.flush(session)
          }
        } finally { lease[Symbol.dispose]() }
        if (cutoff === pending.get(session.id)) return
      }
    }
    void run().catch(() => ctx.logger.debug('视频分镜未能退出后续上下文')).finally(() => pending.delete(session.id))
  })
  ctx.on('dispose', () => { off?.(); pending.clear() })
}
