import { validTarget, type BotSelection, type ChannelSelection } from './targets.ts'
import Schemastery from '@deepseek-ai/schemastery'

export function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T
  const copy: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) copy[k] = cloneValue(v)
  return copy as T
}

const kSchema = Symbol.for('schemastery')

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'select'
  | 'password'
  | 'object'
  | 'array'
  | 'date'
  | 'path'
  | 'dict'
  | 'tuple'
  | 'bitset'
  | 'variant'
  | 'constant'

export interface DynamicOptions {
  refresh?: string
  dependencies?: string[]
  allowCustom?: boolean
}

export interface PathOptions {
  filters?: string[]
  allowCreate?: boolean
}

export interface SettingsField {
  dynamic?: DynamicOptions & { source: string }
  key: string
  label?: string
  type: FieldType
  role?: string
  collapsed?: boolean
  disabled?: boolean
  path?: PathOptions
  branches?: SettingsField[]
  when?: Record<string, unknown>
  section?: string
  literal?: unknown
  flags?: Record<string, number>
  rows?: [number, number]
  default?: unknown
  hint?: string
  min?: number
  max?: number
  step?: number
  options?: Array<{ value: string | number | boolean; label: string; disabled?: boolean }>
  fields?: SettingsField[]
  item?: SettingsField
  required?: boolean
  visibleWhen?: string
  requiredUnless?: string[]
  hidden?: boolean
  deprecated?: boolean
  experimental?: boolean
}

export interface ValidateResult<T> {
  ok: boolean
  value?: T
  error?: string
}

export interface SwitchValue<T> {
  $switch: {
    branches: Array<{ case: { $eq: [{ $: string }, string | number | boolean] }; then: T }>
    default: T
  }
}

export type PathChecker = (path: string, options: PathOptions) => void
export type AnySchema<S = any, T = any> = Schemastery<S, T, any>

declare global {
  namespace Schemastery {
    interface Meta<T = any> {
      title?: string
      visibleWhen?: string
      requiredUnless?: string[]
      path?: PathOptions
      dynamic?: { refresh?: string; dependencies?: string[]; allowCustom?: boolean; source: string }
    }

    interface Static {
      bot(): Schemastery<BotSelection>
      channel(): Schemastery<ChannelSelection>
      path(options?: PathOptions): Schemastery<string>
      dynamic<T extends string | number | boolean = string>(
        name: string,
        options?: DynamicOptions,
      ): Schemastery<T>
      computed<X>(
        inner: X,
      ): Schemastery<
        Schemastery.TypeS<X> | SwitchValue<Schemastery.TypeS<X>>,
        Schemastery.TypeT<X> | SwitchValue<Schemastery.TypeT<X>>
      >
    }
  }

  interface Schemastery<
    S = any,
    T = S,
    Mode extends 'plain' | 'defined' | 'volatile' | 'volatile-defined' = 'plain',
  > {
    title(label: string): Schemastery<S, T, Mode>
    visibleWhen(key: string): Schemastery<S, T, Mode>
    requiredUnless(...keys: string[]): Schemastery<S, T, Mode>
  }
}

const kAuraExtended = Symbol.for('aurabot.schemastery.extended')

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function descOf(schema: AnySchema): string {
  const raw = schema.meta?.description
  if (typeof raw === 'string') return raw
  if (isPlainObject(raw)) {
    return String(raw['zh-CN'] ?? raw['zh'] ?? raw[''] ?? Object.values(raw)[0] ?? '')
  }
  return ''
}

export function isDateSchema(schema: AnySchema): boolean {
  if (schema.type !== 'union' || !Array.isArray(schema.list) || schema.list.length !== 2)
    return false
  const [first, second] = schema.list
  return (
    first?.type === 'is' &&
    (first.constructor === Date || first.constructor === 'Date') &&
    second?.type === 'transform' &&
    second.inner?.type === 'string' &&
    second.inner.meta?.role === 'datetime'
  )
}

export function containsSecret(schema: AnySchema): boolean {
  if (schema.meta?.role === 'secret') return true
  if (schema.inner && containsSecret(schema.inner)) return true
  if (schema.list?.some(containsSecret)) return true
  if (schema.dict && Object.values(schema.dict).some(containsSecret)) return true
  return false
}

export function hasBadge(schema: AnySchema, text: string): boolean {
  return (
    Array.isArray(schema.meta?.badges) && schema.meta.badges.some((badge) => badge?.text === text)
  )
}

function installExtensions() {
  if ((Schemastery as any)[kAuraExtended]) return Schemastery
  ;(Schemastery as any)[kAuraExtended] = true

  Schemastery.prototype.title = function title(label: string) {
    return this.extra('title', label)
  }

  Schemastery.prototype.requiredUnless = function requiredUnless(...keys: string[]) {
    if (this.type !== 'string' || !keys.length || !keys.every((k) => typeof k === 'string' && k.trim()))
      throw new TypeError('requiredUnless 需要文本配置和备用字段名')
    return this.extra('requiredUnless', keys)
  }

  Schemastery.prototype.visibleWhen = function visibleWhen(key: string) {
    return this.extra('visibleWhen', key)
  }

  Schemastery.extend('path', (data, schema, options) => {
    const pathOptions = schema.meta?.path || {}
    const filters = pathOptions.filters
    const pickerRoot = data === 'data/files' && filters?.includes('directory')
    if (
      typeof data !== 'string' ||
      (data && !pickerRoot && !validPickerPath(data) && !validAbsoluteLocalPath(data))
    ) {
      throw new Schemastery.ValidationError('请输入有效的本地绝对路径或插件目录路径', options)
    }
    if (
      data &&
      filters?.length &&
      !filters.includes('directory') &&
      !filters.includes('file') &&
      !filters.some((ext) => data.toLowerCase().endsWith(ext.toLowerCase()))
    ) {
      throw new Schemastery.ValidationError('不支持此文件类型', options)
    }
    return [data]
  })

  for (const kind of ['bot', 'channel'] as const) {
    Schemastery.extend(kind, (data, _schema, options) => {
      if (validTarget(kind, data)) return [data]
      throw new Schemastery.ValidationError(kind === 'bot' ? '请选择有效的机器人' : '请选择有效的频道', options)
    })
  }
  Schemastery.bot = () => new Schemastery<BotSelection>({ type: 'bot' })
  Schemastery.channel = () => new Schemastery<ChannelSelection>({ type: 'channel' })

  Schemastery.extend('dynamic', (data, _schema, options) => {
    if (['string', 'number', 'boolean'].includes(typeof data)) return [data]
    throw new Schemastery.ValidationError('请选择单个候选值', options)
  })

  Schemastery.path = function path(options: PathOptions = {}) {
    return new Schemastery({ type: 'path', meta: { path: options } })
  }

  Schemastery.dynamic = function dynamic<T extends string | number | boolean = string>(
    name: string,
    options: DynamicOptions = {},
  ) {
    return new Schemastery<T>({ type: 'dynamic', meta: { dynamic: { ...options, source: name } } })
  }

  Schemastery.computed = function computed<X>(inner: X) {
    const item = Schemastery.from(inner)
    const condition = Schemastery.object({
      $eq: Schemastery.tuple([
        Schemastery.object({ $: String }),
        Schemastery.union([Number, Boolean, String]),
      ]),
    })
    const rule = Schemastery.object({
      $switch: Schemastery.object({
        branches: Schemastery.array(Schemastery.object({ case: condition.required(), then: item })),
        default: item,
      }).required(),
    }).title('按会话条件取值')
    return Schemastery.union([item, rule]) as any
  }
  return Schemastery
}

export const Schema: typeof Schemastery = installExtensions()
export type SchemaNode<T = unknown> = Schemastery<any, T, any>

export function resolveComputed<T>(value: T | SwitchValue<T>, session: object): T {
  if (!isPlainObject(value) || !Object.hasOwn(value, '$switch')) return value as T
  const config = (value as unknown as SwitchValue<T>).$switch
  for (const branch of config.branches) {
    const [field, expected] = branch.case.$eq
    if (
      Object.hasOwn(session, field.$) &&
      (session as Record<string, unknown>)[field.$] === expected
    ) {
      return branch.then
    }
  }
  return config.default
}

export function isSchema(value: unknown): value is AnySchema {
  return Boolean(
    value &&
      (typeof value === 'function' || typeof value === 'object') &&
      (value as any)[kSchema] === true,
  )
}

export function hasExplicitDefault(schema: AnySchema): boolean {
  if (!Object.hasOwn(schema.meta || {}, 'default') || schema.meta.default === undefined)
    return false
  if (
    (schema.type === 'object' || schema.type === 'dict') &&
    isPlainObject(schema.meta.default) &&
    !Object.keys(schema.meta.default).length
  ) {
    return false
  }
  if (
    (schema.type === 'array' || schema.type === 'tuple') &&
    Array.isArray(schema.meta.default) &&
    !schema.meta.default.length
  ) {
    return false
  }
  if (schema.type === 'bitset' && schema.meta.default === 0) return false
  return true
}

export function validPickerPath(value: string): boolean {
  return (
    value.startsWith('data/files/') &&
    value
      .slice(11)
      .split('/')
      .every(
        (part) =>
          part &&
          part !== '.' &&
          part !== '..' &&
          !/[<>:"|?*\\\x00-\x1f]/.test(part) &&
          !/[ .]$/.test(part) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
}

export function validAbsoluteLocalPath(value: string): boolean {
  const trimmed = String(value || '').trim()
  if (!trimmed || /[\x00-\x1f]/.test(trimmed)) return false
  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed)
  const isUnc = /^\\\\[^\\/\s]+\\[^\\/\s]+/.test(trimmed)
  const isPosix = trimmed.startsWith('/') && !trimmed.startsWith('//')
  if (!isWindowsDrive && !isUnc && !isPosix) return false
  const rest = isWindowsDrive ? trimmed.slice(3) : isUnc ? trimmed.slice(2) : trimmed.slice(1)
  const parts = rest.split(/[\\/]+/).filter(Boolean)
  return parts.every((part) => part !== '.' && part !== '..')
}
