import { createHash } from 'node:crypto'
import { targetOfRoom } from '../../../../../src/core/bot/room.ts'
import { isOwnerRoom, isSandboxRoom } from '../../../../../src/core/config/owners.ts'
import { boundPersona } from '../../../../../src/persona/bindings.ts'
import { checkAllowed } from '../../../../../src/chat/policy/rules/access.ts'

export function observationScope(cfg, chatId: string, identity?: string) {
  const target = targetOfRoom(chatId)
  if (!target || isSandboxRoom(chatId)) return ''
  if (target.type === 'private' && !isOwnerRoom(cfg, chatId)) return ''
  if (!checkAllowed(cfg, { chatId, kind: target.type, groupId: target.type === 'group' ? target.id : '',
    userId: target.type === 'private' ? target.id : '', channelId: target.id }).allowed) return ''
  return JSON.stringify([chatId, identity || boundPersona(cfg, target)])
}

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

export function observationWindows(entries, scopeOf: (room: string) => string) {
  const groups = new Map<string, Map<string, {
    id: string; at: number; source: string; text: string; tag: string; key: string
  }>>()
  const scopes = new Map<string, string>()
  for (const row of entries) {
    const room = row.chatId || ''
    if (row.source === 'chat' && !room) continue
    if (!row.id || !Number.isFinite(row.ts) || Math.abs(row.ts) > 8.64e15 || !String(row.text || '').trim()) continue
    if (room && !scopes.has(room)) scopes.set(room, scopeOf(room))
    if (room && (!row.scopeId || row.scopeId !== scopes.get(room))) continue
    const rows = groups.get(room) ?? new Map()
    const key = digest([row.scopeId, row.source, row.ts, row.text])
    if (!rows.has(key)) rows.set(key, { id: row.id, at: row.ts, source: row.source, text: row.text, tag: row.tag, key })
    groups.set(room, rows)
  }
  return [...groups].flatMap(([room, records]) => {
    const rows = [...records.values()].sort((a, b) => a.at - b.at).slice(-40)
    if (rows.length < 2 || rows[0].at === rows.at(-1).at) return []
    return [{ room, rows, scopeId: scopes.get(room) || '', signature: digest(rows.map(row => row.key)) }]
  }).sort((a, b) => b.rows.at(-1).at - a.rows.at(-1).at)
}

export function ticketEvidence(window: ReturnType<typeof observationWindows>[number], ids: string[]) {
  const refs = new Set(ids)
  const selected = window.rows.filter(row => refs.has(row.id))
  if (refs.size > 8 || selected.length !== refs.size || new Set(selected.map(row => row.at)).size < 2) return
  return {
    signature: digest(selected.map(row => row.key)),
    target: targetOfRoom(window.room) ?? undefined,
    rows: selected.map(({ at, source, text }) =>
      ({ at: new Date(at).toISOString(), source, text: String(text).slice(0, 300) })),
  }
}
