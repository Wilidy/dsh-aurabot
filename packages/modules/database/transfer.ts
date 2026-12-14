import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
  describe,
  currentIdentityFields,
  identityFieldsFor,
  isIdentity,
  pack,
  primary,
  unpack,
  verifyTables,
  type RecordBackend,
  type TableData,
} from './records.ts'
import { startDatabase, type DatabaseBackend } from './engine.ts'
import { startRecordDatabase } from './record-engine.ts'
import { migrateBackend } from './migration.ts'
import type { IdentityDirectory } from '../../../src/core/store/identity.ts'

const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"'
const physical = (name: string) => (isIdentity(name) ? '_aurabot_profile_' + name : name)
const exists = (db: DatabaseSync, name: string) =>
  Boolean(db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(name))
function readValue(value: any, type: string) {
  if (value == null) return value
  if (type === 'boolean') return !!value
  if (type === 'json') return JSON.parse(String(value))
  if (type === 'list') return value ? String(value).split(',') : []
  if (['timestamp', 'time', 'date'].includes(type)) return new Date(Number(value))
  if (type === 'bigint') return BigInt(value)
  if (typeof value === 'bigint') {
    if (!Number.isSafeInteger(Number(value)))
      throw Error('整数精度超出字段范围，请将字段注册为 bigint')
    return Number(value)
  }
  return value
}
function storageValue(value: any, type: string) {
  if (value == null) return null
  if (type === 'json') return JSON.stringify(value)
  if (type === 'list') return value.join(',')
  if (type === 'boolean') return Number(value)
  if (value instanceof Date) return +value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return value
}
function sqlExport(db: DatabaseSync, models: Record<string, any> = {}): TableData[] {
  const catalog = new Map<string, TableData>()
  if (exists(db, '_aurabot_models'))
    for (const row of db.prepare('SELECT name,definition FROM _aurabot_models').all())
      catalog.set(String(row.name), JSON.parse(String(row.definition)))
  const tables: TableData[] = []
  for (const obj of db
    .prepare(
      "SELECT name,type,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL",
    )
    .all()) {
    if (obj.type === 'index') continue
    if (obj.type !== 'table') throw Error('无法迁移数据库专属对象：' + obj.name)
    const table = String(obj.name)
    if (table === '_aurabot_models') continue
    const name = table.replace(/^_aurabot_profile_(user|channel)$/, '$1')
    const cols = db.prepare('SELECT * FROM pragma_table_xinfo(?) ORDER BY cid').all(table)
    if (cols.some((c) => c.hidden)) throw Error('计算列需要先转换为普通字段：' + name)
    const keys = cols
      .filter((c) => c.pk)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((c) => String(c.name))
    if (!keys.length) throw Error('需要主键才能迁移数据表：' + name)
    const autoInc = /\bAUTOINCREMENT\b/i.test(String(obj.sql))
    const t =
      catalog.get(name) ??
      (Object.hasOwn(models, name)
        ? describe(name, models[name])
        : {
            name,
            fields: {},
            config: {
              primary: keys.length === 1 ? keys[0] : keys,
              autoInc,
              unique: [],
              indexes: [],
              foreign: {},
            },
            sequence: 0,
            rows: [],
          })
    if (!catalog.has(name) && !Object.hasOwn(models, name)) {
      for (const index of db
        .prepare('SELECT name,origin,"unique" AS isUnique,partial FROM pragma_index_list(?)')
        .all(table)) {
        if (index.origin === 'pk') continue
        if (index.partial) throw Error('不能迁移部分索引：' + index.name)
        const indexed = db
          .prepare('SELECT name,desc FROM pragma_index_xinfo(?) WHERE key=1 ORDER BY seqno')
          .all(index.name)
        if (indexed.some((i) => !i.name)) throw Error('不能迁移表达式索引：' + index.name)
        if (index.origin === 'u') t.config.unique!.push(indexed.map((i) => String(i.name)))
        else
          t.config.indexes!.push({
            name: String(index.name),
            unique: Boolean(index.isUnique),
            keys: Object.fromEntries(indexed.map((i) => [i.name, i.desc ? 'desc' : 'asc'])),
          })
      }
      for (const fk of db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(table)) {
        if (fk.seq || fk.on_delete !== 'NO ACTION' || fk.on_update !== 'NO ACTION')
          throw Error('不能迁移数据库专属外键：' + name)
        t.config.foreign![String(fk.from)] = [fk.table, fk.to]
      }
    }
    for (const c of cols) {
      const key = String(c.name)
      if (!Object.hasOwn(t.fields, key))
        t.fields[key] = {
          type:
            { INTEGER: 'integer', REAL: 'double', BLOB: 'binary' }[String(c.type).toUpperCase()] ||
            'text',
        }
    }
    if (isIdentity(name)) {
      const builtinFields = identityFieldsFor(name)
      Object.assign(
        t.fields,
        Object.fromEntries(
          Object.entries(builtinFields).map(([k, spec]) => [
            k,
            t.fields[k] || (typeof spec === 'string' ? { type: spec } : { ...spec }),
          ]),
        ),
      )
    }
    if (autoInc)
      t.sequence = Number(
        db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(table)?.seq || 0,
      )
    const stmt = db.prepare('SELECT * FROM ' + ident(table))
    stmt.setReadBigInts(true)
    const builtinFields = isIdentity(name) ? identityFieldsFor(name) : null
    t.rows = stmt.all().map((row) =>
      Object.fromEntries(
        Object.entries(row)
          .filter(
            ([k]) => !builtinFields || primary.includes(k) || !Object.hasOwn(builtinFields, k),
          )
          .map(([k, v]) => [k, pack(readValue(v, t.fields[k].type))]),
      ),
    )
    tables.push(currentIdentityFields(t))
  }
  return tables
}
async function importSql(
  tables: TableData[],
  path: string,
  identityPath: string,
  directory: IdentityDirectory,
) {
  tables = tables.map(currentIdentityFields).map((t) => ({
    ...t,
    rows: t.rows.map((row) => {
      const stored = { ...row }
      const builtinFields = isIdentity(t.name) ? identityFieldsFor(t.name) : null
      for (const [key, field] of Object.entries(t.fields)) {
        if (Object.hasOwn(stored, key) || [t.config.primary].flat().includes(key)) continue
        if (builtinFields && Object.hasOwn(builtinFields, key)) continue
        if (Object.hasOwn(field, 'initial')) stored[key] = field.initial
        else if (field.nullable) stored[key] = null
      }
      return stored
    }),
  }))

  const stage = await startDatabase({ path: ':memory:' }, identityPath, directory, false)
  try {
    const db = stage.driver.db
    for (const t of tables) {
      if (t.name === '_aurabot_imports') {
        db.exec('CREATE TABLE IF NOT EXISTS _aurabot_imports(name TEXT PRIMARY KEY)')
      } else stage.service.extend(t.name as never, unpack(t.fields), t.config as never)
    }
    await stage.service.prepared()
    for (const t of tables) {
      const table = physical(t.name)
      for (const encoded of t.rows) {
        const row = unpack(encoded)
        const keys = Object.keys(row)
        db.prepare(
          'INSERT INTO ' +
            ident(table) +
            ' (' +
            keys.map(ident) +
            ') VALUES (' +
            keys.map(() => '?') +
            ')',
        ).run(...keys.map((k) => storageValue(row[k], t.fields[k].type)))
      }
      if (t.config.autoInc && t.sequence) {
        db.prepare('DELETE FROM sqlite_sequence WHERE name=?').run(table)
        db.prepare('INSERT INTO sqlite_sequence VALUES(?,?)').run(table, t.sequence)
      }
      if (t.name !== '_aurabot_imports')
        db.prepare('INSERT OR REPLACE INTO _aurabot_models VALUES(?,?)').run(
          t.name,
          JSON.stringify({ ...t, rows: [], sequence: 0 }),
        )
    }
    verifyTables(tables, sqlExport(db))
    migrateBackend(db, { path })
  } finally {
    await stage.close()
  }
}
function importLegacy(backend: RecordBackend) {
  if (backend.initialized() || !backend.legacyJournal || !existsSync(backend.legacyJournal)) return
  const bytes = readFileSync(backend.legacyJournal)
  const db = new DatabaseSync(':memory:')
  try {
    for (const line of bytes
      .subarray(0, bytes.lastIndexOf(10) + 1)
      .toString('utf8')
      .split('\n')) {
      if (!line) continue
      const batch = JSON.parse(line, (_k, v) =>
        v && typeof v === 'object' && 'bytes' in v
          ? Buffer.from(v.bytes, 'base64')
          : v && typeof v === 'object' && 'integer' in v
            ? BigInt(v.integer)
            : v,
      )
      for (const [sql, args] of batch) {
        if (
          typeof sql !== 'string' ||
          !/^\s*(?:CREATE\s+(?:TABLE|(?:UNIQUE\s+)?INDEX)|DROP\s+(?:TABLE|INDEX)|ALTER\s+TABLE|INSERT\s|UPDATE\s|DELETE\s)/i.test(
            sql,
          ) ||
          !Array.isArray(args)
        )
          throw Error('旧 JSONL 中存在不支持的事务，原文件已保留')
        db.prepare(sql).run(...args)
      }
    }
    const tables = sqlExport(db)
    backend.replace(tables)
    verifyTables(tables, backend.load())
  } finally {
    db.close()
  }
}
const records = (b: DatabaseBackend): b is RecordBackend => 'kind' in b && b.kind === 'records'
export async function openDatabase(
  backend: DatabaseBackend,
  identityPath: string,
  directory: IdentityDirectory,
) {
  const destination = async (tables: TableData[], target: DatabaseBackend) => {
    if ('kind' in target && target.kind === 'minato') {
      await target.replace(tables)
      verifyTables(tables, await target.load())
    } else if (records(target)) {
      target.replace(tables)
      verifyTables(tables, target.load())
    } else if (target.path !== ':memory:')
      await importSql(tables, target.path, identityPath, directory)
    else throw Error('请先更新旧版 JSONL 插件，再迁移数据库。')
  }
  if ('kind' in backend) {
    if (records(backend)) importLegacy(backend)
    const engine = records(backend)
      ? await startRecordDatabase(backend, directory)
      : await backend.open({
          directory: {
            list: directory.list,
            validateLevel: directory.validateLevel,
            publish: directory.publish,
          },
        })
    const detach = records(backend) ? undefined : await directory.attach(engine.service)
    return {
      ...engine,
      async close() {
        detach?.()
        await engine.close()
      },
      async migrate(target: DatabaseBackend) {
        const unlock = await engine.freeze()
        try {
          await destination(await engine.exportTables(), target)
          return unlock
        } catch (error) {
          unlock()
          throw error
        }
      },
    }
  }
  const engine = await startDatabase(backend, identityPath, directory)
  return {
    ...engine,
    async migrate(target: DatabaseBackend) {
      await engine.service.prepared()
      const db = engine.driver.db
      if (db.isTransaction) throw Error('有事务正在执行，请稍后重试。')
      const unlock = () => {
        if (db.isOpen) db.exec('PRAGMA query_only=OFF')
      }
      if (!('kind' in target)) {
        migrateBackend(db, target)
        db.exec('PRAGMA query_only=ON')
        return unlock
      }
      db.exec('PRAGMA query_only=ON')
      try {
        await destination(sqlExport(db, engine.service.tables), target)
        return unlock
      } catch (error) {
        unlock()
        throw error
      }
    },
  }
}
