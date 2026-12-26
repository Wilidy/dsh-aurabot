import { describe, identityFieldsFor, type RecordBackend, type NativeBackend } from './records.ts'
import { snapshot } from './migration.ts'
import * as Cordis from 'cordis'
import { Database, executeUpdate, type Tables } from 'minato'
import SQLiteDriver from '@minatojs/driver-sqlite'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { SQLInputValue } from 'node:sqlite'
import type { IdentityDirectory, SubjectKey } from '../../../src/core/store/identity.ts'

type Statement = [string, SQLInputValue[]]
export type DatabaseBackend = SQLiteBackend | RecordBackend | NativeBackend
export interface SQLiteBackend {
  path: string
  replaceSnapshot?(
    rows: Iterable<Statement>,
    verify: (restore: NonNullable<SQLiteBackend['restore']>) => void,
  ): void
  restore?(run: (sql: string, params: SQLInputValue[]) => void): void
  commit?(batch: Statement[], snapshot: () => Iterable<Statement>): void
}

const identities = { user: 'users', channel: 'channels' }
const primary = ['platform', 'botId', 'kind', 'id']
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"'

export async function startDatabase(
  backend: SQLiteBackend,
  identityPath: string,
  directory: IdentityDirectory,
  importOld = true,
) {
  interface Fiber extends PromiseLike<unknown> {
    dispose(): Promise<void>
  }
  const { Context } = Cordis as unknown as {
    Context: new () => {
      plugin(plugin: unknown, config?: object): Fiber
      baseUrl: string
      logger: unknown
      provide(name: string, value: unknown): unknown
      database: Database
    }
  }
  const context = new Context()
  context.baseUrl = import.meta.url
  context.provide('logger', context.logger)
  let activeDriver: Adapter
  class Adapter extends SQLiteDriver {
    private pendingProfiles: Parameters<IdentityDirectory['publish']>[0] | null = null
    private batch: Statement[] | null = null
    async start() {
      await super.start()
      activeDriver = this
      backend.restore?.((sql, params) => this.db.prepare(sql).run(...params))
      if (importOld && existsSync(identityPath))
        this.db.prepare('ATTACH DATABASE ? AS directory').run(identityPath)
      this.db.function('effective_auth', (platform, botId, kind, id) =>
        directory.level({ platform, botId, kind, id } as SubjectKey),
      )
    }
    async stop() {
      await this.transactionEnd
      if (this.db?.isOpen) this.db.close()
    }
    model(table: any) {
      const name =
        typeof table === 'string' ? table.replace(/^_aurabot_profile_(user|channel)$/, '$1') : table
      return super.model(name)
    }
    async prepare(table: string, drop?: string[]) {
      if (!Object.hasOwn(identities, table)) {
        await super.prepare(table, drop)
        if (!backend.commit) this.saveModel(table)
        return
      }
      const backing = '_aurabot_profile_' + table
      await super.prepare(backing, drop)
      const builtinFields = identityFieldsFor(table)
      const extra = Object.keys(this.model(table).availableFields()).filter(
        (k) => !Object.hasOwn(builtinFields, k),
      )
      const columns = extra.map((k) => 'profile.' + identifier(k) + ' AS ' + identifier(k))
      const join = primary.map((k) => 'entry.' + k + '=profile.' + k).join(' AND ')
      this.db.exec('DROP VIEW IF EXISTS temp.' + table)
      this.db.exec(
        'CREATE TEMP VIEW ' +
          table +
          ' AS SELECT entry.platform,entry.botId,entry.kind,entry.id,' +
          'entry.name,entry.nickname,entry.seen' +
          (table === 'user'
            ? ",effective_auth(entry.platform,entry.botId,entry.kind,entry.id) AS auth," +
              "COALESCE(entry.is_bot,0) AS is_bot," +
              "COALESCE(entry.channelId,'[]') AS channelId," +
              "COALESCE(entry.channelNicknames,'[]') AS channelNicknames"
            : '') +
          (columns.length ? ',' + columns.join(',') : '') +
          ' FROM main.identity_subject' +
          ' entry LEFT JOIN main.' +
          backing +
          ' profile ON ' +
          join +
          (table === 'user' ? " WHERE entry.kind='user'" : " WHERE entry.kind<>'user'"),
      )
      if (!backend.commit) this.saveModel(table)
    }
    private saveModel(name: string) {
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS _aurabot_models (name TEXT PRIMARY KEY, definition TEXT NOT NULL)',
      )
      const next = describe(name, this.model(name))
      const old = this.db.prepare('SELECT definition FROM _aurabot_models WHERE name=?').get(name)

      if (old) next.fields = { ...JSON.parse(String(old.definition)).fields, ...next.fields }
      if (name === 'channel') delete next.fields.auth
      const definition = JSON.stringify(next)
      if (old?.definition !== definition)
        this.db.prepare('INSERT OR REPLACE INTO _aurabot_models VALUES (?,?)').run(name, definition)
    }
    _update(sel: any, keys: string[], fields: string[], update: any, row: any) {
      if (!Object.hasOwn(identities, sel.table))
        return super._update(sel, keys, fields, update, row)
      const builtinFields = identityFieldsFor(sel.table)
      if (
        fields.some(
          (k) => Object.hasOwn(builtinFields, k) && !['name', 'nickname', 'auth'].includes(k),
        )
      ) {
        throw Error('账号主键、所在群组与最近活动时间由适配器维护')
      }
      executeUpdate(row, update, sel.ref)
      const key = row as SubjectKey
      const values = primary.map((k) => row[k])
      if (fields.includes('auth')) directory.validateLevel(key, row.auth)
      if (
        fields.includes('nickname') &&
        (typeof row.nickname !== 'string' || row.nickname.length > 128)
      )
        throw Error('昵称最长 128 字')
      if (fields.includes('name') && (typeof row.name !== 'string' || row.name.length > 256))
        throw Error('平台名称最长 256 字')
      const builtin = fields.filter((k) => ['name', 'nickname', 'auth'].includes(k))
      if (builtin.length) {
        const columns = builtin.map((k) => (k === 'auth' ? 'level' : k) + '=?')
        this._run(
          'UPDATE identity_subject SET ' +
            columns.join(',') +
            ' WHERE ' +
            primary.map((k) => k + '=?').join(' AND '),
          [
            ...builtin.map((k) =>
              k !== 'auth' ? row[k].trim() : row.auth >= 4 && key.kind === 'user' ? null : row.auth,
            ),
            ...values,
          ],
        )
        const patch = Object.fromEntries(
          builtin.map((k) =>
            k === 'auth'
              ? ['level', row.auth >= 4 && key.kind === 'user' ? null : row.auth]
              : [k, row[k].trim()],
          ),
        )
        const change = {
          key: { platform: key.platform, botId: key.botId, kind: key.kind, id: key.id },
          patch,
        }
        if (this.pendingProfiles) this.pendingProfiles.push(change)
        else directory.publish([change])
      }
      const extra = fields.filter((k) => !Object.hasOwn(builtinFields, k))
      if (!extra.length) return
      const stored = this.sql.dump(row, sel.model)
      const columns = [...primary, ...extra]
      this._run(
        'INSERT INTO _aurabot_profile_' +
          sel.table +
          ' (' +
          columns.map(identifier).join(',') +
          ') VALUES (' +
          columns.map(() => '?').join(',') +
          ') ON CONFLICT DO UPDATE SET ' +
          extra.map((k) => identifier(k) + '=excluded.' + identifier(k)).join(','),
        columns.map((k) => stored[k] ?? null),
      )
    }
    async drop(table: string) {
      if (Object.hasOwn(identities, table)) throw Error('平台身份由框架维护')
      await super.drop(table)
    }
    async dropAll() {
      for (const table of this.tables) if (!Object.hasOwn(identities, table)) await this.drop(table)
    }
    *_snapshot(): Generator<Statement> {
      yield* snapshot(this.db)
    }
    _run(sql: string, params: SQLInputValue[] = [], after?: () => any) {
      if (!backend.commit) return super._run(sql, params, after)
      if (/^BEGIN\b/i.test(sql)) {
        super._run(sql, params)
        this.batch = []
        return
      }
      if (/^ROLLBACK\b/i.test(sql)) {
        this.batch = null
        return super._run(sql, params)
      }
      if (/^COMMIT\b/i.test(sql)) {
        try {
          if (this.batch?.length) backend.commit(this.batch, () => this._snapshot())
          return super._run(sql, params)
        } catch (error) {
          if (this.db.isTransaction) this.db.exec('ROLLBACK')
          throw error
        } finally {
          this.batch = null
        }
      }
      const statement: Statement = [sql, params]
      if (this.batch) {
        const result = super._run(sql, params, after)
        this.batch.push(statement)
        return result
      }
      this.db.exec('SAVEPOINT aurabot_write')
      try {
        const result = super._run(sql, params, after)
        backend.commit([statement], () => this._snapshot())
        this.db.exec('RELEASE aurabot_write')
        return result
      } catch (error) {
        this.db.exec('ROLLBACK TO aurabot_write; RELEASE aurabot_write')
        throw error
      }
    }
    async _ensureSession() {
      await this.transactionEnd
    }
    async withTransaction(run: () => Promise<void>) {
      const previous = this.transactionEnd
      let done: () => void
      this.transactionEnd = new Promise<void>((resolve) => {
        done = resolve
      })
      await previous
      try {
        this.pendingProfiles = []
        this._run('BEGIN TRANSACTION')
        await run()
        this._run('COMMIT')
        directory.publish(this.pendingProfiles)
      } catch (error) {
        if (this.db.isOpen && this.db.isTransaction) this._run('ROLLBACK')
        throw error
      } finally {
        this.pendingProfiles = null
        done()
      }
    }
    private transactionEnd = Promise.resolve()
  }

  const model = context.plugin(Database)
  await model
  const fiber = context.plugin(Adapter, {
    path: backend.path === ':memory:' ? backend.path : pathToFileURL(backend.path).href,
  })
  try {
    await fiber
    const service = context.database
    if (!service) throw Error('数据库驱动启动失败')
    for (const table of Object.keys(identities)) {
      service.extend(
        table as keyof Tables,
        { ...identityFieldsFor(table) } as never,
        { primary: [...primary] } as never,
      )
    }

    const sql = activeDriver.db
    if (
      importOld &&
      existsSync(identityPath) &&
      backend.path !== ':memory:' &&
      sql.prepare("SELECT 1 FROM directory.sqlite_schema WHERE name='plugin_models'").get()
    ) {
      sql.exec('CREATE TABLE IF NOT EXISTS _aurabot_imports (name TEXT PRIMARY KEY)')
      for (const old of sql.prepare('SELECT name,model FROM directory.plugin_models').all()) {
        const name = String(old.name)
        const model = JSON.parse(String(old.model))
        service.extend(name as never, model.fields, { primary: model.primary } as never)
        await service.prepared()
        if (sql.prepare('SELECT 1 FROM _aurabot_imports WHERE name=?').get(name)) continue
        await service.withTransaction(async (tx) => {
          const rows = sql.prepare('SELECT * FROM directory.' + identifier('plugin.' + name)).all()
          for (const row of rows) {
            for (const key of Object.keys(row)) {
              if (row[key] != null && model.fields[key] === 'json')
                row[key] = JSON.parse(String(row[key]))
              if (row[key] != null && model.fields[key] === 'boolean')
                (row as any)[key] = Boolean(row[key])
            }
            await tx.upsert(name as never, [row] as never)
          }
        })
        sql.prepare('INSERT INTO _aurabot_imports VALUES(?)').run(name)
      }
    }
    await service.prepared()
    const detach = importOld ? await directory.attach(service) : undefined
    return {
      service,
      driver: activeDriver as SQLiteDriver,
      close: async () => {
        detach?.()
        await activeDriver.stop()
        await fiber.dispose()
        await model.dispose()
      },
    }
  } catch (error) {
    await activeDriver?.stop()
    await fiber.dispose()
    await model.dispose()
    throw error
  }
}
