import type { Database } from 'minato'
import { bindDatabaseStore } from '../../../src/core/store/database-binding.ts'
import { importLegacyTables } from '../../../src/core/store/migrations/sqlite.ts'
import { createHash } from 'node:crypto'
import { tokenize } from './engine/query/query.ts'
import { batchOf, sheetPage } from './engine/long-term.ts'
import { roomOf } from '../../../src/core/bot/room.ts'
import type { TurnTool } from '../../../src/core/llm/tool-turn.ts'
import type { MemoryWhere, RoomMemory } from '../../../src/types/plugin/services.ts'

type Where = MemoryWhere
type Fact = { id: string; text: string; changed: number; manual?: boolean }
export type { RoomMemory }
declare module 'minato' {
  interface Tables {
    room_fact: Fact & Where
  }
}
export function roomMemory(
  database: () => Database | null,
  file: () => string,
  enabled: () => boolean,
) {
  let closed = false
  const store = bindDatabaseStore(database, async (db) => {
    db.extend(
      'room_fact',
      {
        room: 'string',
        persona: 'string',
        user: 'string',
        id: 'string',
        text: 'text',
        changed: 'double',
        manual: { type: 'boolean', initial: false },
      },
      { primary: ['room', 'persona', 'user', 'id'] },
    )
    await db.prepared()
    await importLegacyTables(db, file(), 'room-facts', {
      facts: (row, tx) => tx.create('room_fact', row),
    })
    return db
  })

  const scope = ({ room, persona, user }: Where) => ({ room, persona, user })
  async function recall(w: Where, query: string, limit: number) {
    if (closed || !enabled() || limit <= 0) return []
    const db = await store()
    if (!db) return []
    const facts = await db.get('room_fact', scope(w), {
      sort: { changed: 'desc' },
      limit: 250,
      fields: ['id', 'text', 'changed'],
    })
    const words = new Set(tokenize(query))
    const unique = new Map<string, Fact>()
    for (const fact of facts) if (!unique.has(fact.id)) unique.set(fact.id, fact)
    const scores = [...unique.values()].map((fact) => {
      const tokens = new Set(tokenize(fact.text))
      const overlap = [...words].filter((t) => tokens.has(t)).length
      return { fact, score: overlap / Math.sqrt(Math.max(1, tokens.size * words.size)) }
    })
    return scores
      .sort((a, b) => b.score - a.score || b.fact.changed - a.fact.changed)
      .slice(0, Math.min(16, limit))
      .map((x) => x.fact)
  }
  async function remember(w: Where, text: unknown) {
    const value = typeof text === 'string' ? text.trim() : ''
    if (!value || [...value].length > 360) throw Error('记忆须为 1 到 360 字')
    const id = createHash('sha256').update(value).digest('hex').slice(0, 24)
    if (closed || !enabled()) throw Error('记忆模块已关闭')
    const db = await store()
    if (!db) throw Error('数据库服务未启用')
    await db.withTransaction(async (tx) => {
      const [prior] = await tx.get('room_fact', { ...scope(w), id })
      if (prior?.manual) return
      await tx.remove('room_fact', { ...scope(w), id })
      await tx.upsert('room_fact', [{ ...w, id, text: value, changed: Date.now() }])
      const saved = await tx.get('room_fact', scope(w), {
        sort: { changed: 'desc', id: 'asc' },
        fields: ['id', 'manual'],
      })
      const keep = Math.max(0, 250 - saved.filter((row) => row.manual).length)
      const excess = [...new Set(saved.filter((row) => !row.manual).map((row) => row.id))].slice(keep)
      if (excess.includes(id)) throw Error('受保护的会话事实已满，请先整理长期记忆')
      if (excess.length) await tx.remove('room_fact', { ...scope(w), id: excess })
    })
    return { ok: true, id }
  }
  function tools(w: Where): TurnTool[] {
    if (closed || !enabled()) return []
    return [
      {
        name: 'memory_remember',
        description:
          '在当前机器人账号的本次聊天中记住用户明确表达的长期事实或偏好。不要存密码、猜测和临时请求。',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        execute: ({ text }) => remember(w, text),
      },
      {
        name: 'memory_recall',
        description: '按关键词回忆当前用户在本聊天中留下的事实。',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
        execute: async ({ query }) => ({ facts: await recall(w, String(query || ''), 8) }),
      },
      {
        name: 'memory_forget',
        description: '用户要求遗忘时，删除本聊天中属于该用户的一条长期记忆。',
        parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        execute: async ({ id }) => {
          const db = !closed && enabled() && (await store())
          if (!db) throw Error('数据库服务未启用')
          const result = await db.remove('room_fact', { ...scope(w), id: String(id) })
          return { removed: result.removed > 0 }
        },
      },
    ]
  }
  const sheetId = (f: Where & Fact) => JSON.stringify([f.room, f.user, f.id])
  const sheetVersion = (f: Where & Fact) => JSON.stringify([f.changed, f.id])
  async function editFacts(persona: string, allowed: (row: Where) => boolean, query, changes?: any[]) {
    const db = !closed && enabled() && (await store())
    if (!db || !persona) throw Error('会话事实暂不可用')
    if (!changes) {
      const rows = (await db.get('room_fact', { persona }, { sort: { changed: 'desc' } }))
        .filter(allowed)
        .map((row) => ({ ...row, about: row.user, chatId: row.room }))
      return sheetPage(rows, query, (row) => ({
        id: sheetId(row),
        version: sheetVersion(row),
        text: row.text,
        about: row.user,
        channel: roomOf(row.room)?.id,
        source: 'room',
        at: row.changed,
        locked: !!row.manual,
      }))
    }
    await db.withTransaction(async (tx) => {
      for (const { id, version, patch, action } of batchOf(changes)) {
        if (!['delete', 'edit'].includes(action)) throw Error('会话事实仅支持修改或遗忘')
        const [room, user, key] = JSON.parse(id)
        if (![room, user, key].every((v) => typeof v === 'string')) throw Error('会话编号无效')
        const where = { room, persona, user }
        const [row] = await tx.get('room_fact', { ...where, id: key })
        if (!row || !allowed(row) || version !== sheetVersion(row)) throw Error('会话事实已改变，请重新加载')
        await tx.remove('room_fact', { ...where, id: key })
        if (action === 'delete') continue
        const text = typeof patch?.text === 'string' ? patch.text.trim() : ''
        if (!text || [...text].length > 360) throw Error('会话事实须为 1 到 360 字')
        const next = createHash('sha256').update(text).digest('hex').slice(0, 24)
        if ((await tx.get('room_fact', { ...where, id: next })).length) throw Error('已存在相同的会话事实')
        await tx.create('room_fact', { ...where, id: next, text, changed: Date.now(), manual: true })
      }
    })
    return { ok: true, count: changes.length }
  }
  return {
    editFacts,
    recall,
    remember,
    tools,
    close() {
      closed = true
    },
  }
}
