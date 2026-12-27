import { Schema } from '../../src/core/config/shape/schema.ts'

export function heartbeatSetting(description: string) {
  return Schema.natural().min(1).max(30).default(5).title('心跳间隔（秒）').description(description)
}

export function heartbeatMs(seconds?: number) {
  return (Number.isInteger(seconds) && seconds >= 1 && seconds <= 30 ? seconds : 5) * 1000
}

export function reconnectDelay(attempt: number, limit = 60_000) {
  const exponent = Math.max(0, Math.min(attempt - 10, 20))
  return Math.min(limit, 5000 * 2 ** exponent)
}
