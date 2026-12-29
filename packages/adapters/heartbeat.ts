import { Schema } from '../../src/core/config/shape/schema.ts'
import timers from 'node:timers/promises'

export function heartbeatSetting(description: string) {
  return Schema.natural().min(1).max(30).default(5).title('心跳间隔（秒）').description(description)
}

export function heartbeatMs(seconds?: number) {
  return (Number.isInteger(seconds) && seconds >= 1 && seconds <= 30 ? seconds : 5) * 1000
}

const fastRetries = 5
const slowRetryMs = 60_000

export function reconnectDelay(attempt: number, limit = slowRetryMs) {
  return Math.min(limit, attempt <= fastRetries ? 5000 : slowRetryMs)
}

export function retryNotice(reason: string, delay: number) {
  return `${reason}，${delay / 1000} 秒后自动重连`
}

export function pollDelay(attempt: number, options: {
  interval: number
  retryAfter?: number
  fastInterval?: number
  slow?: boolean
}) {
  const seconds = Number(options.retryAfter)
  const minimum = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
  const delay = options.slow || attempt > fastRetries ? slowRetryMs : options.fastInterval ?? 5000
  return Math.min(2_147_483_647, Math.max(minimum, options.interval, delay))
}

export async function waitForPoll(ms: number, signal: AbortSignal) {
  try {
    await timers.setTimeout(ms, undefined, { signal })
  } catch (error) {
    if (!signal.aborted) throw error
  }
}
