import { readJson, writeJson } from '../../../../../src/core/store/index.ts'

export type IntentionPurpose = 'greeting' | 'follow-up'

export interface Entry {
  id: string
  owner: string
  note: string
  at: number
  atText: string
  createdAt: number
  nextAt: number
  expiresAt: number
  deadline?: number
  revision?: number
  attempts: number
  lastError: string
}
export interface Appointment extends Entry {
  careTopic: string
  careReviewed: boolean
  repeat?: 'daily' | 'weekly'
}
export interface Intention extends Entry {
  purpose: IntentionPurpose
  finishOn?: 'topic' | 'contact' | 'exchange'
  completeWhen: string
  mode?: 'remind' | 'supervise'
  start?: number
  deliveries?: number
  lastSent?: number
}

export const GRACE_MS = 15 * 60_000
export const RETRY_MS = 5 * 60_000
export const formatTime = (at: number) => {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}
export function parseTime(raw: unknown) {
  const text = String(raw || '')
    .trim()
    .replace('T', ' ')
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) return 0
  const at = new Date(text.replace(' ', 'T')).getTime()
  return Number.isFinite(at) && formatTime(at) === text ? at : 0
}

export function advance(row: Appointment, now: number) {
  if (row.repeat !== 'daily' && row.repeat !== 'weekly') return false
  const date = new Date(row.at)
  const days = row.repeat === 'daily' ? 1 : 7
  if (!Number.isFinite(+date)) return false
  do {
    date.setDate(date.getDate() + days)
  } while (+date + GRACE_MS <= now)
  if (!Number.isFinite(+date)) return false
  Object.assign(row, { at: +date, atText: formatTime(+date), nextAt: +date,
    expiresAt: +date + GRACE_MS, attempts: 0, lastError: '', careReviewed: false,
    revision: (row.revision || 0) + 1 })
  return true
}

export function openList<T extends Entry>(file: () => string, accepts: (row: T) => boolean,
  renew?: (row: T, now: number) => boolean) {
  function save(rows: T[]) {
    writeJson(file(), rows)
  }
  function list(now = Date.now()): T[] {
    const raw: unknown = readJson(file(), [])
    if (!Array.isArray(raw)) return []
    let changed = false
    const rows: T[] = raw.filter(
      (row) =>
        row &&
        typeof row.id === 'string' &&
        typeof row.note === 'string' &&
        typeof row.owner === 'string' &&
        Number.isFinite(row.at) &&
        Number.isFinite(row.nextAt) &&
        accepts(row) &&
        (row.expiresAt > now || (renew?.(row, now) && (changed = true))),
    )
    if (changed || rows.length !== raw.length) save(rows)
    return rows.sort((a, b) => a.at - b.at)
  }
  function update(id: string, edit: (row: T) => boolean) {
    const rows = list()
    const i = rows.findIndex((row) => row.id === id)
    if (i < 0) return false
    if (!edit(rows[i])) rows.splice(i, 1)
    save(rows)
    return true
  }
  return { list, save, update }
}
