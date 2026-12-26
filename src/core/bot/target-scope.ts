import { AsyncLocalStorage } from 'node:async_hooks'
import type { Target } from '../../types/core/target.ts'
import type { BotRef } from './ref.ts'
import { targetOfRoom } from './room.ts'

const active = new AsyncLocalStorage<BotRef>()

export function currentBotRef() {
  return active.getStore()
}

export function withBotRef<T>(ref: BotRef, fn: () => T) {
  return active.run(ref, fn)
}

export function captureTarget(room: Target | string | null) {
  const source = typeof room === 'string' ? targetOfRoom(room) : room
  const target = source ? Object.freeze({
    platform: source.platform, botId: source.botId, type: source.type, id: source.id,
  }) : undefined
  return { target, run: <T>(fn: () => T): T => withBotRef(target, fn) }
}
