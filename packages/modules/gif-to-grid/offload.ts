import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { imageTargets } from '../../../src/core/message/media/offload.ts'

export const videoSheetName = (id: string, page: number) => 'aurabot-video-' + id + '-' + page + '.jpg'
const isSheet = (block) => block.type === 'image' &&
  /^aurabot-video-[a-f0-9-]{36}-\d+\.jpg$/.test(block.attachment?.name || block.name || '')

// Track only the events that introduced our sheets. Ordinary turns never open
// a session history or traverse the surface. Retain unread sheets across aborts.
export function offloadVideoSheets(ctx: PluginContext) {
  const host = ctx.harness
  if (!host?.on || !host.sessions?.get || !host.sessions.flush) return
  const pending = new WeakMap<object, { sources: any[]; seen: number }>()
  const owned = session => ctx.scope.isActive && host.sessions.get(session.id) === session &&
    ctx.chat?.chatOfSession?.(session.id)
  const off = host.on('session/event', (session, event) => {
    const state = pending.get(session)
    if (event.type === 'user/message' || event.type === 'tool/result') {
      const input = event.type === 'user/message' ? event.data : event.data?.message
      if (!Array.isArray(input?.content) || !input.content.some(isSheet) || !owned(session)) return
      const next = state || { sources: [], seen: -1 }
      next.sources.push(event)
      if (next.sources.length > 64) next.sources.shift()
      pending.set(session, next)
      return
    }
    if (!state) return
    if (event.type === 'assistant/message') state.seen = event.seq
    if (event.type !== 'turn/end' || event.data?.reason?.kind !== 'completed' ||
        state.seen < state.sources[0].seq) return

    // The host rejects re-entrant appends during session/event publication.
    const cutoff = state.seen
    void Promise.resolve().then(async () => {
      if (!owned(session) || pending.get(session) !== state) return
      const targets = imageTargets(session, state.sources, cutoff, isSheet)
      if (targets.length) session.append('image/offload', { targets })
      state.sources = state.sources.filter(source => source.seq > cutoff)
      if (!state.sources.length) pending.delete(session)
      if (targets.length) await host.sessions.flush(session)
    }).catch(() => ctx.logger.debug('视频分镜未能退出后续上下文'))
  })
  ctx.on('dispose', () => off?.())
}
