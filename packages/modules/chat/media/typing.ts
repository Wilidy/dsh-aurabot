import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'

export function registerTyping(ctx: PluginContext, publish = true) {
  const active = new Set<() => void>()
  ctx.on('dispose', () => {
    for (const stop of active) stop()
  })
  const typing = {
    repeat(ping: () => void, ended: () => void) {
      const started = Date.now()
      const cancel = ctx.setInterval(() => {
        if (Date.now() - started > 6 * 60_000) return stop()
        ping()
      }, 15_000, '私聊输入状态')
      function stop() {
        if (!active.delete(stop)) return
        cancel()
        ended()
      }
      active.add(stop)
      return stop
    },
  }
  if (publish) ctx.provide('chat-typing', typing)
  return typing
}

export interface TypingDeps {
  service: () => { repeat(ping: () => void, ended: () => void): () => void } | undefined
  isDisposed: () => boolean
  getConfig: () => any
  bot: () => any
}

export function createTyping({ isDisposed, getConfig, bot, service }: TypingDeps) {
  const typing = new Map<string, () => void>()

  function startTyping(key: string, chat: any) {
    if (isDisposed()) return
    const cfg = getConfig()
    if (chat.kind !== 'private' || !cfg.enabled || typing.has(key)) return
    const account = bot()
    if (typeof account?.sendTyping !== 'function') return
    const ping = () => {
      if (!isDisposed()) account.sendTyping(String(chat.userId), 'private').catch(() => {})
    }
    ping()
    const stop = service()?.repeat(ping, () => typing.delete(key))
    if (stop) typing.set(key, stop)
  }

  function stopTyping(key: string) {
    typing.get(key)?.()
  }

  function stopAll() {
    for (const key of [...typing.keys()]) stopTyping(key)
  }

  return { startTyping, stopTyping, stopAll }
}
