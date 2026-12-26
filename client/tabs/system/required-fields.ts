import { instanceSettings, mergePluginSettings } from '../../../src/core/config/plugin-settings.ts'
import { alternativeConfigured } from '../../../src/core/config/shape/required.ts'

export function pluginInstanceValues(mod, ext, instance: string) {
  const fields = mod.settings || []
  const values = instanceSettings(ext, fields, instance)
  const row = Array.isArray(ext?.instances)
    ? ext.instances.find(item => (item?.id ?? item?.name) === instance)
    : undefined
  for (const field of fields) {
    if (field.type !== 'password') continue
    const flag = field.key + 'Set'
    if (!Object.hasOwn(row?.config || {}, flag)) delete values[flag]
  }
  return mergePluginSettings(mod.defaults || {}, values, fields)
}

export function fieldVisible(
  field: { when?: Record<string, unknown>; hidden?: boolean; visibleWhen?: string },
  siblings: object,
): boolean {
  return (
    !field.hidden &&
    Object.entries(field.when || {}).every(([k, v]) => siblings[k] === v) &&
    (!field.visibleWhen || siblings[field.visibleWhen] === true)
  )
}

export function isFieldValueEmpty(
  field: { type?: string; item?: unknown },
  value: unknown,
  saved = false,
): boolean {
  if (field.type === 'password') {
    if (value === null) return true
    if (saved && (value === undefined || value === '')) return false
    return value === undefined || String(value).trim() === ''
  }
  if (field.item) return !Array.isArray(value) || value.length === 0
  if (field.type === 'dict') {
    return (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value as Record<string, unknown>).length === 0
    )
  }
  if (field.type === 'number') {
    return value === undefined || value === null || value === '' || Number.isNaN(Number(value))
  }
  if (
    field.type === 'boolean' ||
    field.type === 'switch' ||
    field.type === 'constant' ||
    field.type === 'bitset'
  ) {
    return false
  }
  return value === undefined || value === null || String(value).trim() === ''
}

export function findMissingRequiredFields(
  fields: Array<{
    key: string
    label?: string
    type?: string
    item?: unknown
    required?: boolean
    requiredUnless?: string[]
    hidden?: boolean
    visibleWhen?: string
    when?: Record<string, unknown>
  }> = [],
  values: Record<string, unknown> = {},
  savedFlags?: Record<string, unknown>,
): Array<{ key: string; label: string }> {
  const missing: Array<{ key: string; label: string }> = []
  for (const field of fields) {
    if (!field.required || !fieldVisible(field, values)) continue
    if (alternativeConfigured(field.requiredUnless, values, savedFlags ?? values)) continue
    const saved = Boolean(savedFlags?.[field.key + 'Set'] ?? values[field.key + 'Set'])
    if (isFieldValueEmpty(field, values[field.key], saved)) {
      missing.push({ key: field.key, label: field.label || field.key })
    }
  }
  return missing
}
