import { isDeepStrictEqual } from 'node:util'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as Cordis from 'cordis'
import { Database, executeQuery, executeUpdate } from 'minato'
import MemoryDriver from '@minatojs/driver-memory'
import type { IdentityDirectory, SubjectKey } from '../../../src/core/store/identity.ts'
import {
  describe,
  currentIdentityFields,
  identityFieldsFor,
  isIdentity,
  keyOf,
  pack,
  primary,
  unpack,
  type RecordBackend,
  type TableData,
} from './records.ts'

export async function startRecordDatabase(backend: RecordBackend, directory: IdentityDirectory) {
  const catalog = new Map(backend.load().map(currentIdentityFields).map((t) => [t.name, t]))
  const context = new (Cordis as any).Context()
  const model = context.plugin(Database)
  await model
  let tail = Promise.resolve()
  let frozen = false
  const inside = new AsyncLocalStorage<boolean>()
  const changes = new Set<string>()
  const profiles: { key: SubjectKey; patch: Record<string, any> }[] = []
  class Adapter extends MemoryDriver {
    declare session?: object
    async start() {
      this._store = Object.create(null)
      this._indexes = Object.create(null)
      this._store._fields = []
      for (const t of catalog.values()) {
        this._store[t.name] = t.rows.map(unpack)
        if (t.config.autoInc)
          this._store._fields.push({ table: t.name, field: t.config.primary, autoInc: t.sequence })
      }
    }
    async _ensureSession() {
      if (!inside.getStore()) await tail
    }
    table(sel: any, env?: any): any[] {
      if (typeof sel !== 'string' || !isIdentity(sel)) return super.table(sel, env)
      const items = directory.list(
        sel === 'user' ? 'users' : 'channels',
        '',
        '',
        '',
        2147483647,
        0,
      ).rows
      const extra = new Map((this._store[sel] || []).map((row) => [keyOf(row, primary), row]))
      return items.map((item: any) => {
        const key = keyOf(item, primary)
        const row = {
          ...this.model(sel).create(),
          ...extra.get(key),
          ...Object.fromEntries(primary.map((k) => [k, item[k]])),
          name: item.name,
          nickname: item.nickname,
          seen: item.seen,
          ...(sel === 'user'
            ? {
                auth: item.effective,
                channelId: item.channelId ?? [],
                channelNicknames: item.channelNicknames ?? [],
              }
            : {}),
        }
        for (const change of profiles)
          if (keyOf(change.key, primary) === key) Object.assign(row, change.patch)
        return row
      })
    }
    image(name: string) {
      const t = describe(name, this.model(name))
      t.rows = (this._store[name] || []).map(pack)
      t.sequence = this._store._fields.find((x) => x.table === name)?.autoInc || 0
      return t
    }
    private async batch<T>(run: () => Promise<T>): Promise<T> {
      if (this.session || inside.getStore()) return run()
      return this.exclusive(run)
    }
    private async exclusive<T>(run: () => Promise<T>): Promise<T> {
      const previous = tail
      let release: () => void
      tail = new Promise((resolve) => {
        release = resolve
      })
      await previous
      try {
        if (frozen) throw Error('数据库正在切换')
        const before = structuredClone(this._store)
        const indexes = structuredClone(this._indexes)
        try {
          const result = await inside.run(true, run)
          const published: Parameters<IdentityDirectory['publish']>[0] = []
          for (const { key, patch } of profiles) {
            const entry = this._store.identity_subject?.find(
              (r) => keyOf(r, primary) === keyOf(key, primary),
            )
            if (!entry) throw Error('账号已移除')
            const fields = Object.fromEntries(
              Object.entries(patch).map(([name, value]) => {
                if (name === 'auth')
                  return ['level', key.kind === 'user' && value >= 4 ? null : value]
                if (typeof value !== 'string' || value.length > (name === 'nickname' ? 128 : 256))
                  throw Error('无效的账号名称或昵称')
                return [name, value.trim()]
              }),
            )
            Object.assign(entry, fields)
            changes.add('identity_subject')
            published.push({ key, patch: fields })
          }
          const writes = [...changes]
            .filter((k) => Object.hasOwn(this._store, k))
            .map((k) => this.image(k))
          const drops = [...changes].filter((k) => !Object.hasOwn(this._store, k))
          if (writes.length || drops.length) backend.commit(writes, drops)
          directory.publish(published)
          for (const t of writes) catalog.set(t.name, t)
          for (const name of drops) catalog.delete(name)
          return result
        } catch (error) {
          this._store = Object.assign(Object.create(null), before)
          this._indexes = indexes
          throw error
        } finally {
          changes.clear()
          profiles.length = 0
        }
      } finally {
        release!()
      }
    }
    async withTransaction(run: (session?: any) => Promise<void>) {
      await this.exclusive(() => run({}))
    }
    async prepare(name: string) {
      const model = this.model(name)
      const previous = catalog.get(name)
      const next = describe(name, model)
      if (
        previous &&
        isDeepStrictEqual(previous.fields, next.fields) &&
        isDeepStrictEqual(previous.config, next.config)
      )
        return
      await this.batch(async () => {
        if (!Object.hasOwn(this._store, name)) this._store[name] = []

        if (previous)
          for (const row of this._store[name])
            for (const [key, field] of Object.entries(next.fields)) {
              const before = previous.fields[key]?.type
              const value = row[key]
              if (value == null || before === field.type) continue
              if (
                field.type === 'json' &&
                ['text', 'string'].includes(before) &&
                typeof value === 'string'
              )
                row[key] = JSON.parse(value)
              if (field.type === 'list' && typeof value === 'string')
                row[key] = value ? value.split(',') : []
              if (field.type === 'boolean' && typeof value === 'number') row[key] = Boolean(value)
              if (['date', 'time', 'timestamp'].includes(field.type) && typeof value === 'number')
                row[key] = new Date(value)
            }
        if (!isIdentity(name))
          for (const row of this._store[name]) {
            for (const [key, field] of Object.entries(model.availableFields())) {
              if (!Object.hasOwn(row, key)) {
                const old = field.legacy?.find((k) => Object.hasOwn(row, k))
                if (old) {
                  row[key] = row[old]
                  delete row[old]
                } else if (field.initial !== undefined) row[key] = structuredClone(field.initial)
              }
            }
          }
        changes.add(name)
      })
    }
    async create(sel: any, data: any) {
      if (isIdentity(sel.table)) throw Error('平台身份由框架维护')
      return this.batch(async () => {
        const result = await super.create(sel, data)
        this.track(sel)
        return result
      })
    }
    private track(sel: any) {
      const { table, model } = sel
      if (model.autoInc) {
        let counter = this._store._fields.find((f) => f.table === table)
        if (!counter)
          this._store._fields.push((counter = { table, field: model.primary, autoInc: 0 }))
        for (const row of this._store[table])
          counter.autoInc = Math.max(counter.autoInc, Number(row[model.primary]) || 0)
      }
      const indexes = [
        model.primary,
        ...model.unique,
        ...(model.indexes || []).filter((i) => i.unique).map((i) => Object.keys(i.keys)),
      ]
      for (const keys of indexes) {
        const seen = new Set<string>()
        for (const row of this._store[table]) {
          if ([keys].flat().some((k) => row[k] == null)) continue
          const key = keyOf(row, keys)
          if (seen.has(key)) throw Error('数据表唯一键重复：' + table)
          seen.add(key)
        }
      }
      changes.add(table)
    }
    async upsert(sel: any, data: any[], keys: string[]) {
      if (isIdentity(sel.table)) throw Error('平台身份由框架维护')
      return this.batch(async () => {
        let inserted = 0,
          matched = 0
        for (const update of data) {
          const row = this._store[sel.table].find((r) => keys.every((k) => r[k] === update[k]))
          if (row) {
            executeUpdate(row, update, sel.ref)
            matched++
          } else {
            await this.create(sel, executeUpdate(sel.model.create(), update, sel.ref))
            inserted++
          }
        }
        this.track(sel)
        return { inserted, matched }
      })
    }
    async set(sel: any, update: any) {
      return this.batch(async () => {
        if (!isIdentity(sel.table)) {
          const result = await super.set(sel, update)
          this.track(sel)
          return result
        }
        const fields = Object.keys(update)
        const builtinFields = identityFieldsFor(sel.table)
        if (
          fields.some(
            (k) => Object.hasOwn(builtinFields, k) && !['name', 'nickname', 'auth'].includes(k),
          )
        )
          throw Error('账号主键、所在群组与最近活动时间由适配器维护')
        const rows = this.table(sel.table).filter((r) => executeQuery(r, sel.query, sel.ref))
        for (const row of rows) {
          executeUpdate(row, update, sel.ref)
          const key = Object.fromEntries(primary.map((k) => [k, row[k]])) as unknown as SubjectKey
          const patch = Object.fromEntries(
            fields.filter((k) => Object.hasOwn(builtinFields, k)).map((k) => [k, row[k]]),
          )
          if (Object.hasOwn(patch, 'auth')) directory.validateLevel(key, patch.auth)
          if (Object.keys(patch).length) profiles.push({ key, patch })
          const extras = fields.filter((k) => !Object.hasOwn(builtinFields, k))
          if (!extras.length) continue
          let stored = this._store[sel.table].find((r) => keyOf(r, primary) === keyOf(key, primary))
          if (!stored) this._store[sel.table].push((stored = { ...key }))
          Object.assign(stored, Object.fromEntries(extras.map((k) => [k, row[k]])))
          changes.add(sel.table)
        }
        return { matched: rows.length }
      })
    }
    async remove(sel: any) {
      if (isIdentity(sel.table)) throw Error('平台身份由框架维护')
      return this.batch(async () => {
        const result = await super.remove(sel)
        changes.add(sel.table)
        return result
      })
    }
    async drop(name: string) {
      if (isIdentity(name)) throw Error('平台身份由框架维护')
      return this.batch(async () => {
        await super.drop(name)
        this._store._fields = this._store._fields.filter((f) => f.table !== name)
        changes.add(name)
      })
    }
    async dropAll() {
      await this.batch(async () => {
        for (const name of catalog.keys()) if (!isIdentity(name)) await this.drop(name)
      })
    }
  }
  const fiber = context.plugin(Adapter, {})
  try {
    await fiber
    const service: Database = context.database
    for (const name of ['user', 'channel'])
      service.extend(
        name as never,
        {
          ...identityFieldsFor(name),
          ...(name === 'channel' && { assignee: 'string', flag: 'unsigned' }),
        } as never,
        { primary: [...primary] } as never,
      )
    for (const t of catalog.values())
      service.extend(t.name as never, unpack(t.fields), t.config as never)
    await service.prepared()
    const detach = await directory.attach?.(service)
    return {
      service,
      async freeze() {
        frozen = true
        await tail
        return () => {
          frozen = false
        }
      },
      exportTables: () => structuredClone([...catalog.values()]),
      close: async () => {
        frozen = true
        await tail
        detach?.()
        await fiber.dispose()
        await model.dispose()
      },
    }
  } catch (error) {
    await fiber.dispose()
    await model.dispose()
    throw error
  }
}
