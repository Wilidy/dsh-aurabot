import { HISTORY_LIMIT, type SandboxMessage } from '../../../packages/adapters/sandbox/protocol.ts'

export interface Feed {
  rows: SandboxMessage[]
  more: boolean
}

type Page = { messages: SandboxMessage[]; hasEarlier: boolean }

export type PendingBubble = {
  key: string
  at: number
  draft: string
  files: File[]
}

export function settleBubble(keys: Map<string, string>, key: string, message: SandboxMessage) {
  keys.set(message.id, key)
  if (keys.size > HISTORY_LIMIT) keys.delete(keys.keys().next().value)
}

export function recoverDraft(attempt: PendingBubble, typing: string) {
  return typing
    ? { draft: typing, files: [], unsent: attempt }
    : { draft: attempt.draft, files: attempt.files, unsent: null }
}

export function entranceDistance(height: number, bottom: number, mine: boolean) {
  if (height <= 0) return 0
  return Math.round(Math.min(height * .92, Math.max(mine ? 64 : 36, height - bottom + 16)))
}

function limitFeed(rows: SandboxMessage[], more: boolean): Feed {
  return { rows: rows.slice(-HISTORY_LIMIT), more: rows.length < HISTORY_LIMIT && more }
}

export function mergePage(feed: Feed, { messages, hasEarlier }: Page, before?: string): Feed {
  const { rows } = feed
  if (before && rows[0]?.id !== before) return feed
  if (!rows.length) return limitFeed(messages, hasEarlier)
  const known = new Map(rows.map((row, i) => [row.id, i]))
  if (before) return limitFeed([...messages.filter(row => !known.has(row.id)), ...rows], hasEarlier)
  if (!messages.length) return feed
  let first = -1
  let last = -1
  for (const row of messages) {
    const index = known.get(row.id)
    if (index === undefined) continue
    if (first < 0) first = index
    last = index
  }
  const earlier = first > 0 ? rows.slice(0, first) : []
  const newer = last < 0 ? rows.filter(row => row.at >= messages.at(-1).at) : rows.slice(last + 1)
  const merged = [...earlier, ...messages, ...newer]
  if (merged.length === rows.length && merged.every((row, i) => row.id === rows[i].id)
      && (earlier.length || hasEarlier === feed.more)) return feed
  return limitFeed(merged, earlier.length ? feed.more : hasEarlier)
}

export function appendReceipt(feed: Feed, message: SandboxMessage): Feed {
  if (feed.rows.some(row => row.id === message.id)) return feed
  return limitFeed([...feed.rows, message], feed.more)
}

export function newBubbleIds(previous: Feed, next: Feed, initial: boolean): string[] {
  if (previous === next) return []
  const tail = previous.rows.at(-1)
  if (!tail && initial) return []
  const index = tail ? next.rows.findIndex(row => row.id === tail.id) : -1
  if (index < 0 && initial) return []
  return next.rows.slice(Math.max(index + 1, next.rows.length - 5)).map(row => row.id)
}
