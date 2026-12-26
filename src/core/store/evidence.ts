import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'minato'
import { importLegacyTables } from './migrations/sqlite.ts'

export interface Evidence {
  personaId?: string
  personaName?: string
  id: string
  role: 'user' | 'assistant'
  text: string
  speakerId: string
  at: number
  contextAt: number
}

function legacyEvidence(line: string): Evidence {
  const row = JSON.parse(line)
  if (
    !row ||
    typeof row.id !== 'string' ||
    !row.id ||
    typeof row.text !== 'string' ||
    !['user', 'assistant'].includes(row.role) ||
    !Number.isFinite(row.at) ||
    !Number.isFinite(row.contextAt ?? row.at)
  )
    throw Error('Invalid conversation evidence')
  return { ...row, speakerId: String(row.speakerId ?? ''), contextAt: row.contextAt ?? row.at }
}

type Address = { scope: string; room: string }
declare module 'minato' {
  interface Tables {
    chat_evidence: Address & Evidence & { seq: number }
    chat_imported_room: Address
  }
}

export async function openEvidenceStore(
  db: Database,
  directory: string,
  legacyPersonas?: () => string[],
  identityFor?: (namespace: string) => { selfId: string; personaId: string } | undefined,
) {
  db.extend(
    'chat_evidence',
    {
      scope: 'string',
      room: 'string',
      seq: 'unsigned',
      id: 'string',
      role: 'string',
      text: 'text',
      speakerId: 'string',
      personaId: 'string',
      personaName: 'string',
      at: 'double',
      contextAt: 'double',
    },
    { primary: ['scope', 'room', 'seq'], unique: [['scope', 'room', 'id']] },
  )
  db.extend(
    'chat_imported_room',
    { scope: 'string', room: 'string' },
    { primary: ['scope', 'room'] },
  )
  await db.prepared()
  await importLegacyTables(db, join(directory, 'evidence.db'), 'chat-evidence', {
    evidence: (row, tx) => tx.create('chat_evidence', row),
    imported_rooms: (row, tx) => tx.create('chat_imported_room', row),
  })
  async function length(tx: Database, key: Address) {
    const [last] = await tx.get('chat_evidence', key, {
      sort: { seq: 'desc' },
      limit: 1,
      fields: ['seq'],
    })
    return last?.seq ?? 0
  }
  async function append(tx: Database, key: Address, row: Evidence) {
    if ((await tx.get('chat_evidence', { ...key, id: row.id }, ['seq'])).length) return false
    await tx.create('chat_evidence', { ...row, ...key, seq: 1 + (await length(tx, key)) })
    return true
  }
  function journalFile(scope: string, room: string) {
    const hash = createHash('sha256')
      .update(scope + '\0' + room)
      .digest('hex')
    return join(directory, hash + '.jsonl')
  }
  async function migrate(scope: string, room: string, journalOnly = false) {
    const key = { scope, room }
    const digest = /^account:[a-f0-9]{64}$/.test(scope)
    const account = !journalOnly && scope.startsWith('account:') && legacyPersonas
    const identity = digest && account ? identityFor?.(scope) : undefined
    if (digest && account && !identity) return
    const marker = identity ? { room, scope: 'identity-v2:' + scope } : key
    if ((await db.get('chat_imported_room', marker)).length) return
    const checkIdentity = () => {
      if (!identity) return
      const current = identityFor?.(scope)
      if (current?.selfId !== identity.selfId || current.personaId !== identity.personaId)
        throw Error('迁移期间登录账号或人格已变化，稍后重试')
    }
    if (account) {
      const journals = new Set(legacyPersonas().filter(id => id && !id.includes(':')))
      if (identity) journals.add('account:' + identity.selfId)
      for (const id of journals)
        if (existsSync(journalFile(id, room))) await migrate(id, room, true)
    }
    await db.withTransaction(async (tx) => {
      if ((await tx.get('chat_imported_room', marker)).length) return
      checkIdentity()
      const journal = journalFile(scope, room)
      if (existsSync(journal) && !(await tx.get('chat_imported_room', key)).length) {
        const lines = readFileSync(journal, 'utf8').split('\n')
        for (const [i, line] of lines.entries()) {
          if (!line.trim()) continue
          try {
            if (!(await append(tx, key, legacyEvidence(line)))) throw Error('Duplicate evidence ID')
          } catch (cause) {
            const reason =
              cause instanceof SyntaxError && i === lines.length - 1
                ? 'incomplete tail'
                : 'corrupt record'
            throw Error(`Conversation journal ${reason} at line ${i + 1}; preserving source`, {
              cause,
            })
          }
        }
      }
      if (account) {
        const self = identity?.selfId ?? scope.slice('account:'.length)
        const rows = await tx.get('chat_evidence', { room }, { sort: { at: 'asc', seq: 'asc' } })
        const plain = 'account:' + self
        const blocked = new Set<string>()
        const confirmed = new Set<string>()
        const ids = new Set<string>()
        for (const row of rows) {
          if (row.role === 'assistant' && row.speakerId) {
            const owners = row.speakerId === self ? confirmed : blocked
            owners.add(row.scope)
          }
          if (identity ? row.scope === scope : row.scope.startsWith('account:')) ids.add(row.id)
        }
        let seq = await length(tx, key)
        for (const row of rows) {
          if (row.scope.startsWith('account:') && (!identity || row.scope !== plain)) continue
          if (identity && (row.personaId || row.scope) !== identity.personaId) continue
          if (identity && row.scope !== plain && !confirmed.has(row.scope)) continue
          if (blocked.has(row.scope) || ids.has(row.id)) continue
          ids.add(row.id)
          await tx.create('chat_evidence', {
            ...row,
            ...key,
            seq: ++seq,
            personaId: row.personaId || row.scope,
          })
        }
      }
      checkIdentity()
      await tx.create('chat_imported_room', marker)
      checkIdentity()
    })
  }
  return {
    migrate: (scope: string, room: string) => migrate(scope, room),
    async append(scope: string, room: string, row: Evidence) {
      let inserted = false
      await db.withTransaction(async (tx) => {
        inserted = await append(tx, { scope, room }, row)
      })
      return inserted
    },
    length: (scope: string, room: string) => length(db, { scope, room }),
    range: (scope: string, room: string, after: number, through: number) =>
      db.get(
        'chat_evidence',
        { scope, room, seq: { $gt: after, $lte: through } },
        {
          sort: { seq: 'asc' },
          fields: [
            'id',
            'role',
            'text',
            'speakerId',
            'at',
            'contextAt',
            'personaId',
            'personaName',
          ],
        },
      ),
  }
}
