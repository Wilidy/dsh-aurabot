import { createHash } from 'node:crypto'
import { readJson, writeJson } from '../../../src/core/store/index.ts'

const HOUR = 3600000
function dayKey(d: Date) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

export function messageActivity(file: string, log, now = Date.now) {
  type Hour = { received: number; sent: number; dau?: number | null }
  const saved = readJson(file, null)
  const hours = new Map<number, Hour>()
  const days = new Map<string, number>()
  const seen = new Set<string>()
  let day = ''
  const hourOf = (date: Date) => date.getTime() - ((date.getMinutes() * 60 + date.getSeconds()) * 1000 + date.getMilliseconds())
  let lastHour = hourOf(new Date(now()))
  if (Array.isArray(saved?.hours)) for (const h of saved.hours.slice(-24)) {
    if (Number.isFinite(h?.at) && Number.isSafeInteger(h.received) && Number.isSafeInteger(h.sent)) hours.set(h.at, h)
  }
  if (Array.isArray(saved?.days)) for (const d of saved.days.slice(-24)) {
    if (typeof d?.day === 'string' && Number.isSafeInteger(d.users)) days.set(d.day, d.users)
  }
  if (saved?.day === dayKey(new Date(now())) && Array.isArray(saved.seen)) {
    day = saved.day
    for (const key of saved.seen) seen.add(key)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  function windowAt() {
    const date = new Date(now())
    const key = dayKey(date)
    const at = hourOf(date)
    for (let t = Math.max(lastHour, at - 23 * HOUR); t < at; t += HOUR) {
      const sample = hours.get(t) ?? { received: 0, sent: 0 }
      sample.dau = dayKey(new Date(t)) === day ? seen.size : 0
      hours.set(t, sample)
    }
    lastHour = at
    if (key !== day) {
      day = key
      seen.clear()
      const earliest = new Date(date)
      earliest.setDate(date.getDate() - 23)
      for (const date of days.keys()) if (date < dayKey(earliest) || date > day) days.delete(date)
    }
    for (const stamp of hours.keys()) if (stamp < at - 23 * HOUR || stamp > at) hours.delete(stamp)
    return { at, date }
  }
  function report() {
    const { at, date } = windowAt()
    return {
      hours: Array.from({ length: 24 }, (_, i) => {
        const start = at - (23 - i) * HOUR
        const row = hours.get(start)
        const dau = start === at ? seen.size : Number.isSafeInteger(row?.dau) ? row.dau : null
        return { at: start, received: row?.received ?? 0, sent: row?.sent ?? 0, dau }
      }),
      days: Array.from({ length: 24 }, (_, i) => {
        const d = new Date(date)
        d.setDate(d.getDate() - 23 + i)
        const key = dayKey(d)
        return { day: key, users: days.get(key) ?? 0 }
      }),
    }
  }
  function flush() {
    if (!timer) return
    clearTimeout(timer)
    timer = undefined
    try { writeJson(file, { ...report(), day, seen: [...seen] }) }
    catch (err) { log.warn('无法保存活跃统计', err.message) }
  }
  function record(kind: 'received' | 'sent', platform?: string, user?: string) {
    const { at } = windowAt()
    const row = hours.get(at) ?? { received: 0, sent: 0 }
    row[kind]++
    hours.set(at, row)
    if (kind === 'received' && user) {
      seen.add(createHash('sha256').update(JSON.stringify([day, platform, user])).digest('hex'))
      days.set(day, seen.size)
    }
    row.dau = seen.size
    timer ??= setTimeout(flush, 5000)
    timer.unref?.()
  }
  return { report, record, flush }
}
