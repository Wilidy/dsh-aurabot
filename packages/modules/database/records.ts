import { isDeepStrictEqual } from 'node:util'

import type { TableData } from '../../../src/types/plugin/database.ts'
export type { TableData, RecordBackend, NativeBackend } from '../../../src/types/plugin/database.ts'

export const primary = ['platform', 'botId', 'kind', 'id']
export const identityFields = {
  platform: 'string',
  botId: 'string',
  kind: 'string',
  id: 'string',
  name: 'string',
  nickname: 'string',
  seen: 'double',
} as const
export const userIdentityFields = {
  ...identityFields,
  auth: 'integer',
  channelId: { type: 'json', initial: [] },
  channelNicknames: { type: 'json', initial: [] },
} as const
export const identityFieldsFor = (table: string): Record<string, any> =>
  table === 'user' ? userIdentityFields : identityFields
export const isIdentity = (table: string) => table === 'user' || table === 'channel'
export const keyOf = (row: any, keys: string | string[]) =>
  JSON.stringify(
    [keys].flat().map((k) => row[k]),
    (_k, v) => (typeof v === 'bigint' ? String(v) : v),
  )

export function pack(value: any): any {
  if (typeof value === 'bigint') return { $aura: ['integer', String(value)] }
  if (value instanceof Date) return { $aura: ['date', value.getTime()] }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    return {
      $aura: [
        'bytes',
        Buffer.from(
          value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        ).toString('base64'),
      ],
    }
  if (Array.isArray(value)) return value.map(pack)
  if (!value || typeof value !== 'object') return value
  const pairs = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k, pack(v)])
  return Object.hasOwn(value, '$aura') ? { $aura: ['object', pairs] } : Object.fromEntries(pairs)
}
export function unpack(value: any): any {
  if (Array.isArray(value)) return value.map(unpack)
  if (!value || typeof value !== 'object') return value
  if (Object.hasOwn(value, '$aura')) {
    const [type, data] = value.$aura
    if (type === 'date') return new Date(data)
    if (type === 'integer') return BigInt(data)
    if (type === 'bytes') return Uint8Array.from(Buffer.from(data, 'base64')).buffer
    if (type === 'object') return Object.fromEntries(data.map(([k, v]) => [k, unpack(v)]))
    throw Error('无法识别数据库值类型')
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpack(v)]))
}
export function currentIdentityFields(table: TableData) {
  if (table.name !== 'channel' || !Object.hasOwn(table.fields, 'auth')) return table
  const { auth, ...fields } = table.fields
  return {
    ...table,
    fields,
    rows: table.rows.map(({ auth, ...row }) => row),
  }
}
export function describe(name: string, model: any): TableData {
  const fields = Object.fromEntries(
    Object.entries(model.availableFields()).map(([k, v]: [string, any]) => [
      k,
      pack({
        type: v.deftype || v.type.type,
        nullable: v.nullable,
        initial: v.initial,
        length: v.length,
        precision: v.precision,
        scale: v.scale,
      }),
    ]),
  )
  return {
    name,
    fields,
    config: pack({
      primary: model.primary,
      autoInc: model.autoInc,
      unique: model.unique,
      indexes: model.indexes,
      foreign: model.foreign,
    }),
    sequence: 0,
    rows: [],
  }
}
export function verifyTables(expected: TableData[], actual: TableData[]) {
  const fail = (table: string, detail: string): never => {
    throw Error(`目标库的结构或数据与原库不一致（${table}：${detail}），已取消切换。`)
  }
  const target = new Map(actual.map((t) => [t.name, t]))
  if (target.size !== expected.length) fail('表数量', `${expected.length} → ${target.size}`)
  for (const t of expected) {
    const other = target.get(t.name)
    if (!other) throw Error('目标库缺少表：' + t.name)
    for (const key of ['fields', 'config', 'sequence'] as const) {
      if (!isDeepStrictEqual(t[key], other[key])) fail(t.name, key)
    }
    if (t.rows.length !== other.rows.length) fail(t.name, '行数')
    const rows = new Map(other.rows.map((row) => [keyOf(row, t.config.primary), row]))
    for (const row of t.rows) {
      const key = keyOf(row, t.config.primary)
      const match = rows.get(key)
      if (!match) return fail(t.name, '主键')
      if (!isDeepStrictEqual(row, match)) {
        const fields = Object.keys({ ...row, ...match }).filter(
          (k) =>
            !Object.hasOwn(row, k) ||
            !Object.hasOwn(match, k) ||
            !isDeepStrictEqual(row[k], match[k]),
        )
        fail(t.name, '字段 ' + fields.join('、'))
      }
      rows.delete(key)
    }
  }
}
