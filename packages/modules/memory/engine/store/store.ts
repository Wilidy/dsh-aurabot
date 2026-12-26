import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'minato'
import type { MemoryState } from '../../../../../src/types/memory.ts'
import {
  readLegacyMemory,
  validateMemory,
} from '../../../../../src/core/store/migrations/persona-memory.ts'

declare module 'minato' {
  interface Tables {
    bot_memory: { scope: string; version: number; state: MemoryState }
    persona_memory: { scope: string; version: number; state: MemoryState }
  }
}

export class MemoryConflictError extends Error {
  readonly code = 'MEMORY_CONFLICT'
  constructor() {
    super('记忆已被其他操作更新，请重试')
  }
}
export const isMemoryConflict = (error: unknown) =>
  error instanceof MemoryConflictError ||
  (error as { code?: string } | null)?.code === 'MEMORY_CONFLICT'

async function openScopedMemories(
  db: Database,
  table: 'bot_memory' | 'persona_memory',
  roots: { scope: string; dir: string }[] = [],
  batchRestoreFile?: string,
) {
  db.extend(table, { scope: 'string', version: 'unsigned', state: 'json' }, { primary: 'scope' })
  await db.prepared()
  if (batchRestoreFile && existsSync(batchRestoreFile)) {
    const raw = JSON.parse(readFileSync(batchRestoreFile, 'utf8'))
    const entries = Array.isArray(raw) ? raw : []
    for (const entry of entries) {
      if (!entry || typeof entry.scope !== 'string' || !entry.state) continue
      validateMemory(entry.state)
      await db.withTransaction(async (tx) => {
        const [current] = await tx.get(table, { scope: entry.scope })
        await tx.upsert(table, [
          { scope: entry.scope, version: (current?.version || 0) + 1, state: entry.state },
        ])
      })
    }
    unlinkSync(batchRestoreFile)
  }
  for (const { scope, dir } of roots) {
    const restore = join(dir, 'memory-restore.json')
    const restoring = existsSync(restore)
    if (!restoring && (await db.get(table, { scope }, { fields: ['scope'] })).length) continue
    const state = restoring
      ? JSON.parse(readFileSync(restore, 'utf8'))
      : await readLegacyMemory(dir)
    if (!state) continue
    validateMemory(state)
    await db.withTransaction(async (tx) => {
      const [current] = await tx.get(table, { scope })
      if (restoring || !current)
        await tx.upsert(table, [{ scope, version: (current?.version || 0) + 1, state }])
    })
    if (restoring) unlinkSync(restore)
  }
  const data = new Map((await db.get(table, {})).map((row) => [row.scope, row]))
  const writers = new Map<string, Promise<void>>()
  function open(scope: string) {
    type Draft = { state: MemoryState; version: number; changed: boolean }
    const drafts = new AsyncLocalStorage<Draft>()
    let closed = false
    const current = () => data.get(scope) ?? { scope, version: 0, state: { items: [] } }
    async function commit(draft: Draft) {
      validateMemory(draft.state)
      const next = { scope, version: draft.version + 1, state: draft.state }
      await db.withTransaction(async (tx) => {
        const [row] = await tx.get(table, { scope }, { fields: ['version'] })
        if (closed) throw Error('记忆库已关闭')
        if ((row?.version ?? 0) !== draft.version) {
          const [latest] = await tx.get(table, { scope })
          if (latest) data.set(scope, latest)
          else data.delete(scope)
          throw new MemoryConflictError()
        }
        await tx.upsert(table, [next])
      })
      data.set(scope, next)
      draft.version = next.version
      draft.changed = false
    }

    function run<T>(action: () => T): T | Promise<Awaited<T>> {
      if (closed) throw Error('记忆库已关闭')
      if (drafts.getStore()) return action()
      const { state, version } = current()
      const draft = { state, version, changed: false }
      const result = drafts.run(draft, action)
      if (result instanceof Promise)
        return result.then(async (value) => {
          if (draft.changed) await commit(draft)
          return value
        })
      if (draft.changed) return commit(draft).then(() => result as Awaited<T>)
      return result
    }

    function write<T>(action: () => T) {
      if (drafts.getStore()) return run(action)
      const result = (writers.get(scope) ?? Promise.resolve()).then(async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await run(action)
          } catch (error) {
            if (!isMemoryConflict(error) || attempt >= 3) throw error
          }
        }
      })
      const release = () => {
        if (writers.get(scope) === tail) writers.delete(scope)
      }
      const tail = result.then(release, release)
      writers.set(scope, tail)
      return result
    }
    return {
      run,
      write,
      async checkpoint() {
        const draft = drafts.getStore()
        if (draft?.changed) await commit(draft)
      },
      refresh() {
        const draft = drafts.getStore()
        if (!draft) return
        const latest = current()
        draft.state = latest.state
        draft.version = latest.version
        draft.changed = false
      },
      load: () => structuredClone(drafts.getStore()?.state ?? current().state),
      snapshot: () => structuredClone(current().state),
      save(state: MemoryState) {
        const draft = drafts.getStore()
        if (!draft || closed) throw Error('记忆写入缺少有效的操作上下文')
        draft.state = structuredClone(state)
        draft.changed = true
      },
      close: () => {
        closed = true
      },
    }
  }
  return {
    open,
    scopes: () => [...data.keys()],
    async remove(scope: string) {
      if (!scope) throw Error('不能删除默认记忆')
      await db.remove(table, { scope })
      data.delete(scope)
    },
  }
}

export function openBotMemories(
  db: Database,
  roots: { scope: string; dir: string }[] = [],
  batchRestoreFile?: string,
) {
  return openScopedMemories(db, 'bot_memory', roots, batchRestoreFile)
}

export function openPersonaMemories(db: Database, roots: { scope: string; dir: string }[] = []) {
  return openScopedMemories(db, 'persona_memory', roots)
}
