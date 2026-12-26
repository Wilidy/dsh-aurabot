import { validTarget, targetSchema } from './targets.ts'
import { alternativeConfigured } from './required.ts'
import {
  cloneValue,
  type FieldType,
  type SettingsField,
  type ValidateResult,
  type PathChecker,
  type AnySchema,
  isPlainObject,
  descOf,
  isDateSchema,
  containsSecret,
  hasBadge,
  Schema,
  hasExplicitDefault,
} from './schema-extensions.ts'

export {
  type FieldType,
  type DynamicOptions,
  type PathOptions,
  type SettingsField,
  type ValidateResult,
  type SwitchValue,
  type PathChecker,
  type AnySchema,
  Schema,
  type SchemaNode,
  resolveComputed,
  isSchema,
  validPickerPath,
  validAbsoluteLocalPath,
} from './schema-extensions.ts'

export function schemaDefaultValue(schema: AnySchema): unknown {
  if (schema.meta?.required && !hasExplicitDefault(schema)) return undefined
  if (schema.type === 'object') {
    const computed = schemaDefaults(schema)
    if (hasExplicitDefault(schema) && isPlainObject(schema.meta.default)) {
      return { ...computed, ...cloneValue(schema.meta.default) }
    }
    return computed
  }
  if (schema.type === 'intersect') return schemaDefaults(schema)
  if (Object.hasOwn(schema.meta || {}, 'default') && schema.meta.default !== undefined) {
    return cloneValue(schema.meta.default)
  }
  if (isDateSchema(schema)) return undefined
  switch (schema.type) {
    case 'const':
      return schema.value
    case 'tuple':
      return (schema.list || []).map((node) => schemaDefaultValue(node))
    case 'dict':
      return {}
    case 'bitset':
      return 0
    case 'path':
      return ''
    case 'union':
      return schema.list?.length ? schemaDefaultValue(schema.list[0]) : undefined
    case 'boolean':
      return false
    case 'number':
      return schema.meta?.min ?? 0
    case 'string':
      return ''
    case 'array':
      return []
    default:
      return undefined
  }
}

export function schemaDefaults(schema: AnySchema): Record<string, unknown> {
  if (schema.type === 'intersect') {
    const list = schema.list || []
    const values = Object.assign(
      {},
      ...list.filter((n) => n.type === 'object').map((n) => schemaDefaults(n)),
    )
    for (const node of list.filter((n) => n.type === 'union')) {
      const r = validateSchema(node, values)
      if (r.ok && isPlainObject(r.value)) Object.assign(values, r.value)
    }
    return values
  }
  if (schema.type !== 'object' || !schema.dict) return {}
  const out: Record<string, unknown> = {}
  for (const [key, node] of Object.entries(schema.dict)) {
    const value = schemaDefaultValue(node)
    if (value !== undefined) out[key] = value
  }
  return out
}

function fieldTypeOf(schema: AnySchema): FieldType {
  if (containsSecret(schema)) return 'password'
  if (isDateSchema(schema)) return 'date'
  if (schema.type === 'intersect') return 'object'
  if (schema.type === 'union' && schema.list?.length) {
    return schema.list.every((n) => n.type === 'const') ? 'select' : 'variant'
  }
  if (schema.type === 'const') return 'constant'
  if (
    schema.type === 'path' ||
    schema.type === 'dict' ||
    schema.type === 'tuple' ||
    schema.type === 'bitset' ||
    schema.type === 'object' ||
    schema.type === 'array' ||
    schema.type === 'boolean' ||
    schema.type === 'number'
  ) {
    return schema.type
  }
  if (['dynamic', 'bot', 'channel'].includes(schema.type)) return 'select'
  if (schema.type === 'string' && schema.meta?.role === 'textarea') return 'textarea'
  return 'text'
}

export function schemaToSettings(schema: AnySchema, prefix = ''): SettingsField[] {
  if (schema.type === 'intersect') {
    return (schema.list || []).flatMap((node) => {
      if (node.type !== 'union') {
        const section = descOf(node) || node.meta?.title || undefined
        return schemaToSettings(node, prefix).map((field) => ({ ...field, section }))
      }
      return (node.list || []).flatMap((branch) => {
        const fields = schemaToSettings(branch, prefix)
        const when = Object.fromEntries(
          fields.filter((f) => f.type === 'constant').map((f) => [f.key, f.literal]),
        )
        const section = descOf(branch) || branch.meta?.title || undefined
        return fields.filter((f) => f.type !== 'constant').map((f) => ({ ...f, when, section }))
      })
    })
  }
  if (schema.type !== 'object' || !schema.dict) return []
  const fields: SettingsField[] = []
  for (const [key, node] of Object.entries(schema.dict)) {
    fields.push(schemaToField(node, prefix ? `${prefix}.${key}` : key))
  }
  return fields
}

export function schemaToField(schema: AnySchema, key: string): SettingsField {
  const desc = descOf(schema)
  const type = fieldTypeOf(schema)
  const field: SettingsField = {
    key,
    label: schema.meta?.title || desc || key,
    type,
  }
  if (hasExplicitDefault(schema) && !containsSecret(schema))
    field.default = cloneValue(schema.meta.default)
  if (schema.type === 'bot' || schema.type === 'channel') field.dynamic = { source: 'aurabot.' + schema.type }
  if (schema.meta?.dynamic) field.dynamic = { ...schema.meta.dynamic }
  if (schema.meta?.collapse) field.collapsed = true
  if (schema.meta?.disabled) field.disabled = true
  if (schema.type === 'const') field.literal = schema.value
  if (schema.meta?.path) field.path = { ...schema.meta.path }
  if (schema.bits) field.flags = { ...schema.bits }
  if (schema.list?.length && schema.type !== 'intersect' && !isDateSchema(schema)) {
    if (schema.type === 'union' && type === 'select') {
      field.options = schema.list
        .filter((n) => !n.meta?.hidden)
        .map((n) => ({
          value: n.value as string | number | boolean,
          label: n.meta?.title || descOf(n) || String(n.value),
          ...(n.meta?.disabled ? { disabled: true } : {}),
        }))
    } else {
      field.branches = schema.list
        .filter((n) => n.type !== 'transform' && !n.meta?.hidden)
        .map((n) => schemaToField(n, ''))
    }
  }
  if (schema.type === 'object' || schema.type === 'intersect')
    field.fields = schemaToSettings(schema)
  if (schema.meta?.role) field.role = schema.meta.role
  if (schema.meta?.role === 'textarea' && Array.isArray(schema.meta?.extra?.rows)) {
    const [min, max] = schema.meta.extra.rows
    if (Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min) {
      field.rows = [min, max]
    }
  }
  if (schema.inner && schema.type !== 'lazy') field.item = schemaToField(schema.inner, '')
  if (schema.meta?.step !== undefined) field.step = schema.meta.step
  if (desc) field.hint = desc
  if (schema.meta?.max !== undefined) field.max = schema.meta.max
  if (schema.meta?.min !== undefined) field.min = schema.meta.min
  if (schema.meta?.required) field.required = true
  if (schema.meta?.requiredUnless) {
    field.required = true
    field.requiredUnless = schema.meta.requiredUnless
  }
  if (schema.meta?.visibleWhen) field.visibleWhen = schema.meta.visibleWhen
  if (schema.meta?.hidden) field.hidden = true
  if (hasBadge(schema, 'deprecated')) field.deprecated = true
  if (hasBadge(schema, 'experimental')) field.experimental = true
  return field
}

export function schemaToJSONSchema(schema: AnySchema): Record<string, any> {
  const out: Record<string, any> = {}
  if (isDateSchema(schema)) {
    Object.assign(out, { type: 'string', format: 'date-time' })
  } else if (schema.type === 'const') {
    out.const = schema.value
  } else if (schema.type === 'union' && schema.list?.length) {
    if (schema.list.every((n) => n.type === 'const')) out.enum = schema.list.map((n) => n.value)
    else out.anyOf = schema.list.map((n) => schemaToJSONSchema(n))
  } else if (schema.type === 'intersect' && schema.list?.length) {
    out.allOf = schema.list.map((n) => schemaToJSONSchema(n))
  } else if (schema.type === 'tuple' && schema.list) {
    Object.assign(out, {
      type: 'array',
      prefixItems: schema.list.map((n) => schemaToJSONSchema(n)),
      minItems: schema.list.length,
      maxItems: schema.list.length,
    })
  } else if (schema.type === 'dict' && schema.inner) {
    Object.assign(out, { type: 'object', additionalProperties: schemaToJSONSchema(schema.inner) })
  } else if (schema.type === 'bitset') {
    out.type = 'integer'
  } else if (schema.type === 'path') {
    out.type = 'string'
  } else if (schema.type === 'transform' && schema.inner) {
    Object.assign(out, schemaToJSONSchema(schema.inner))
  } else if (schema.type === 'bot' || schema.type === 'channel') {
    Object.assign(out, targetSchema(schema.type === 'channel'))
  } else if (schema.type === 'dynamic') {
    out.type = ['string', 'number', 'boolean']
  } else if (schema.type === 'number') {
    out.type = schema.meta?.step === 1 ? 'integer' : 'number'
  } else if (schema.type !== 'any') {
    out.type = schema.type
  }
  if (schema.type === 'object') {
    const fields = Object.entries(schema.dict || {})
    out.properties = Object.fromEntries(
      fields.map(([name, node]) => [name, schemaToJSONSchema(node)]),
    )
    out.required = fields
      .filter(([, node]) => Boolean(node.meta?.required) && !hasExplicitDefault(node))
      .map(([name]) => name)
    out.additionalProperties = false
  }
  if (schema.type === 'array' && schema.inner) out.items = schemaToJSONSchema(schema.inner)
  const desc = descOf(schema)
  if (desc) out.description = desc
  if (hasExplicitDefault(schema)) out.default = schema.meta.default
  if (schema.meta?.min !== undefined) out.minimum = schema.meta.min
  if (schema.meta?.max !== undefined) out.maximum = schema.meta.max
  return out
}

export function validateSchema<T = unknown>(
  schema: AnySchema,
  input: unknown,
  checkPath?: PathChecker,
  mode: 'complete' | 'draft' = 'complete',
): ValidateResult<T> {
  const missing = input === undefined || input === null
  const isRequired = Boolean(schema.meta?.required)
  const emptyRequiredString = isRequired && typeof input === 'string' && !input.trim()
  if (isRequired && (missing || emptyRequiredString)) {
    if (mode === 'draft') return { ok: true, value: input as T }
    return { ok: false, error: '必填项为空' }
  }
  if (missing) return { ok: true, value: schemaDefaultValue(schema) as T }

  if (isDateSchema(schema)) {
    if (input === '' && !isRequired) return { ok: true, value: undefined }
    try {
      const [val] = Schema.resolve(input, schema, {}, true)
      return { ok: true, value: val as T }
    } catch {
      return { ok: false, error: '日期无效' }
    }
  }

  switch (schema.type) {
    case 'path': {
      try {
        Schema.resolve(input, schema, {}, true)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (input && checkPath) {
        try {
          checkPath(String(input), schema.meta?.path || {})
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      return { ok: true, value: input as T }
    }
    case 'bot':
    case 'channel':
      return validTarget(schema.type, input) ? { ok: true, value: input as T } :
        { ok: false, error: schema.type === 'bot' ? '请选择有效的机器人' : '请选择有效的频道' }
    case 'dynamic': {
      try {
        const [val] = Schema.resolve(input, schema, {}, true)
        return { ok: true, value: val as T }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    case 'const': {
      return input === schema.value
        ? { ok: true, value: input as T }
        : { ok: false, error: '值不匹配' }
    }
    case 'bitset': {
      const flags = schema.bits || {}
      const mask = Object.values(flags).reduce((a, b) => a | b, 0)
      const n =
        Array.isArray(input) && input.every((k) => typeof k === 'string' && Object.hasOwn(flags, k))
          ? input.reduce((a, k) => a | flags[k], 0)
          : input
      return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && (n & mask) === n
        ? { ok: true, value: n as T }
        : { ok: false, error: '位集选项无效' }
    }
    case 'transform': {
      const inner = schema.inner!
      const result = validateSchema(inner, input, checkPath, 'complete')
      if (!result.ok) {
        if (mode === 'complete') return { ok: false, error: result.error }
        return validateSchema(inner, input, checkPath, 'draft') as ValidateResult<T>
      }
      try {
        return { ok: true, value: schema.callback!(result.value, {}) as T }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    case 'intersect': {
      if (!isPlainObject(input)) return { ok: false, error: '要对象' }
      const value: Record<string, unknown> = {}
      for (const node of schema.list || []) {
        const r = validateSchema(node, { ...input, ...value }, checkPath, mode)
        if (!r.ok) return { ok: false, error: r.error }
        if (isPlainObject(r.value)) Object.assign(value, r.value)
      }
      return { ok: true, value: value as T }
    }
    case 'dict': {
      if (!isPlainObject(input)) return { ok: false, error: '要字典' }
      const entries: Array<[string, unknown]> = []
      for (const [key, value] of Object.entries(input)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key))
          return { ok: false, error: '无效字典键' }
        const r = validateSchema(schema.inner!, value, checkPath, mode)
        if (!r.ok) return { ok: false, error: `${key}：${r.error}` }
        entries.push([key, r.value])
      }
      return { ok: true, value: Object.fromEntries(entries) as T }
    }
    case 'tuple': {
      const list = schema.list || []
      if (!Array.isArray(input) || input.length !== list.length)
        return { ok: false, error: '元组长度不符' }
      const out: unknown[] = []
      for (let i = 0; i < list.length; i++) {
        const r = validateSchema(list[i], input[i], checkPath, mode)
        if (!r.ok) return { ok: false, error: `${i}：${r.error}` }
        out.push(r.value)
      }
      return { ok: true, value: out as T }
    }
    case 'union': {
      const branches = schema.list || []
      if (mode === 'draft') {
        const complete = validateSchema<T>(schema, input, checkPath, 'complete')
        if (complete.ok) return complete
      }
      const exact = branches.filter(
        (n) =>
          n.type === typeof input ||
          (n.type === 'const' && n.value === input) ||
          (n.type === 'array' && Array.isArray(input)),
      )
      for (const node of [...exact, ...branches.filter((n) => !exact.includes(n))]) {
        const r = validateSchema(node, input, checkPath, mode)
        if (r.ok) return r as ValidateResult<T>
      }
      if (branches.every((n) => n.type === 'const')) {
        return { ok: false, error: `只能是 ${branches.map((n) => n.value).join(' / ')}` }
      }
      return { ok: false, error: '不符合任何可选类型' }
    }
    case 'array': {
      if (!Array.isArray(input)) return { ok: false, error: '要数组' }
      if (!schema.inner) return { ok: true, value: input as T }
      const out: unknown[] = []
      for (const [i, v] of input.entries()) {
        const r = validateSchema(schema.inner, v, checkPath, mode)
        if (!r.ok) return { ok: false, error: `第 ${i + 1} 项：${r.error}` }
        out.push(r.value)
      }
      return { ok: true, value: out as T }
    }
    case 'object': {
      if (!isPlainObject(input)) return { ok: false, error: '要对象' }
      if (!schema.dict) return { ok: true, value: input as T }
      const out: Record<string, unknown> = {}
      for (const [key, node] of Object.entries(schema.dict)) {
        const value = (input as Record<string, unknown>)[key]
        if (
          mode === 'complete' && node.meta?.requiredUnless &&
          (value == null || (typeof value === 'string' && !value.trim())) &&
          !alternativeConfigured(node.meta.requiredUnless, input as Record<string, unknown>)
        ) return { ok: false, error: key + '：未填写该项或完整的备用配置' }
        const r = validateSchema(node, value, checkPath, mode)
        if (!r.ok) return { ok: false, error: `${key}：${r.error}` }
        out[key] = r.value
      }
      return { ok: true, value: out as T }
    }
    case 'boolean': {
      if (typeof input === 'boolean') return { ok: true, value: input as T }
      if (input === 'true' || input === 1) return { ok: true, value: true as T }
      if (input === 'false' || input === 0) return { ok: true, value: false as T }
      return { ok: false, error: '要 true / false' }
    }
    case 'number': {
      if (typeof input === 'string' && !input.trim()) return { ok: false, error: '要数字' }
      const num = typeof input === 'number' ? input : Number(input)
      if (!Number.isFinite(num)) return { ok: false, error: '要数字' }
      if (schema.meta?.step === 1 && !Number.isInteger(num)) return { ok: false, error: '要整数' }
      if (schema.meta?.min !== undefined && num < schema.meta.min)
        return { ok: false, error: `不能小于 ${schema.meta.min}` }
      if (schema.meta?.max !== undefined && num > schema.meta.max)
        return { ok: false, error: `不能大于 ${schema.meta.max}` }
      return { ok: true, value: num as T }
    }
    case 'string': {
      if (typeof input === 'number' && !schema.meta?.pattern && !isRequired) {
        return { ok: true, value: String(input) as T }
      }
      try {
        const [val] = Schema.resolve(input, schema, {}, true)
        return { ok: true, value: val as T }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    default: {
      try {
        const [val] = Schema.resolve(input, schema, {}, true)
        return { ok: true, value: val as T }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  }
}
