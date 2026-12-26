import { alternativeConfigured } from '../../config/shape/required.ts'
import { realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from '../../store/index.ts'
import { isDeepStrictEqual } from 'node:util'
import { instanceSettings, mergePluginSettings } from '../../config/plugin-settings.ts'
import { isSchema, Schema, validateSchema } from '../../config/shape/schema.ts'
import { isObj, type RawConfig } from '../../config/state/shared.ts'
import type { ModuleDef } from '../loader.ts'

export class PluginConfigError extends TypeError {}

function fieldVisibleForValues(
  field: { when?: Record<string, unknown>; hidden?: boolean; visibleWhen?: string },
  values: RawConfig,
): boolean {
  return (
    Object.entries(field.when || {}).every(([k, v]) => values[k] === v) &&
    (!field.visibleWhen || values[field.visibleWhen] === true)
  )
}

function isSettingValueEmpty(field: { type?: string; item?: unknown }, value: unknown): boolean {
  if (field.item) return !Array.isArray(value) || value.length === 0
  if (field.type === 'dict') return !isObj(value) || Object.keys(value).length === 0
  if (field.type === 'number')
    return value === undefined || value === null || value === '' || Number.isNaN(Number(value))
  if (
    field.type === 'boolean' ||
    field.type === 'switch' ||
    field.type === 'constant' ||
    field.type === 'bitset'
  )
    return false
  return value === undefined || value === null || String(value).trim() === ''
}

export function missingRequiredFields(
  def: ModuleDef,
  input: RawConfig,
  instance?: string,
): Array<{ key: string; label: string }> {
  const fields = def.settings ?? []
  if (!fields.length) return []
  const merged = mergePluginSettings(
    def.defaults ?? {},
    instanceSettings(input, fields, instance),
    fields,
  )
  const missing: Array<{ key: string; label: string }> = []
  for (const field of fields) {
    if (!field.required || !fieldVisibleForValues(field, merged)) continue
    if (alternativeConfigured(field.requiredUnless, merged)) continue
    if (isSettingValueEmpty(field, merged[field.key])) {
      missing.push({ key: field.key, label: field.label || field.key })
    }
  }
  return missing
}

const commandFlag = Schema.boolean().default(false)

function normalized(
  def: ModuleDef,
  input: RawConfig,
  instance: string | undefined,
  purpose: 'read' | 'start' | 'save',
): RawConfig {
  const merged = mergePluginSettings(def.defaults ?? {}, input, def.settings ?? [])
  if (!isSchema(def.config)) return merged
  const checked = validateSchema(
    def.config,
    merged,
    purpose !== 'read'
      ? (path, options) => {
          const home = realpathSync(
            dataDir('modules-data', def.id, ...(instance ? ['instances', instance] : [])),
          )
          const file = join(home, path.slice('data/'.length))
          if (realpathSync(file) !== file) throw Error('路径包含目录链接')
          const info = statSync(file)
          const filters = options.filters || []
          if (
            info.isDirectory()
              ? !filters.includes('directory')
              : !info.isFile() ||
                (filters.length > 0 &&
                  !filters.includes('file') &&
                  !filters.some(
                    (ext) => ext.startsWith('.') && file.toLowerCase().endsWith(ext.toLowerCase()),
                  ))
          ) {
            throw Error('路径类型与配置项不符')
          }
        }
      : undefined,
    purpose === 'save' ? 'draft' : 'complete',
  )
  if (!checked.ok || !isObj(checked.value)) throw new TypeError(checked.error || '插件配置应为对象')
  const value = checked.value
  if (
    def.settings?.some((field) => field.key === 'registerCommands') &&
    !Object.hasOwn(value, 'registerCommands')
  ) {
    const flag = validateSchema(commandFlag, merged.registerCommands)
    if (!flag.ok) throw new TypeError('registerCommands 应为布尔值')
    value.registerCommands = flag.value
  }
  return value
}

function configDetail(def: ModuleDef, message: string) {
  const field = def.settings?.find((field) => message.startsWith(field.key + '：'))
  if (field?.requiredUnless?.length && message === field.key + '：未填写该项或完整的备用配置')
    return '请填写' + (field.label || field.key) + '。' + (field.hint || '')
  return field?.label ? field.label + message.slice(field.key.length) : message
}

export function settingsProblem(def: ModuleDef, input: RawConfig): string {
  if (!isSchema(def.config)) return ''
  const base = instanceSettings(input, def.settings ?? [])
  const checked = validateSchema(
    def.config,
    mergePluginSettings(def.defaults ?? {}, base, def.settings ?? []),
  )
  return checked.ok ? '' : configDetail(def, checked.error || '插件配置无效')
}

export function canRunWithSettings(def: ModuleDef, input: RawConfig): boolean {
  return !settingsProblem(def, input)
}

function normalizedOverrides(own: RawConfig, effective: RawConfig): RawConfig {
  return Object.fromEntries(
    Object.entries(own).map(([key, value]) => {
      const next = effective[key]
      if (!Object.hasOwn(effective, key)) return [key, value]
      return [key, isObj(value) && isObj(next) ? normalizedOverrides(value, next) : next]
    }),
  )
}

export function normalizePluginEdit(
  def: ModuleDef,
  previous: RawConfig,
  next: RawConfig,
): RawConfig {
  if (!isSchema(def.config)) return next
  const fields = def.settings ?? []
  const base = instanceSettings(next, fields)
  const result = isDeepStrictEqual(base, instanceSettings(previous, fields))
    ? { ...next }
    : { ...next, ...normalizedOverrides(base, normalized(def, base, undefined, 'save')) }
  if (Array.isArray(next.instances)) {
    result.instances = next.instances.map((row) => {
      if (!isObj(row) || !isObj(row.config)) return row
      const id = row.id ?? row.name
      if (typeof id !== 'string') return row
      const resolved = instanceSettings(result, fields, id)
      const prior =
        Array.isArray(previous.instances) &&
        previous.instances.some((r) => isObj(r) && (r.id ?? r.name) === id)
      if (prior && isDeepStrictEqual(resolved, instanceSettings(previous, fields, id))) return row
      return {
        ...row,
        config: normalizedOverrides(row.config, normalized(def, resolved, id, 'save')),
      }
    })
  }
  return result
}

export function pluginSettings(
  def: ModuleDef,
  instance: string | undefined,
  read: () => RawConfig,
  warn: (message: string) => void,
) {
  let lastValid: RawConfig | undefined
  let lastError = ''
  function settings() {
    try {
      lastValid = normalized(
        def,
        instanceSettings(read(), def.settings ?? [], instance),
        instance,
        lastValid === undefined ? 'start' : 'read',
      )
      lastError = ''
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!lastValid) throw new PluginConfigError('配置无效：' + configDetail(def, message))
      if (message !== lastError) warn(message)
      lastError = message
    }
    return structuredClone(lastValid)
  }
  function update(patch: unknown) {
    if (!isObj(patch) || Object.hasOwn(patch, 'instances'))
      throw new TypeError('请提交当前实例的配置字段')
    const previous = read()
    const candidate = mergePluginSettings(
      instanceSettings(previous, def.settings ?? [], instance),
      patch,
      def.settings ?? [],
    )
    const value = normalized(def, candidate, instance, 'save')
    if (isSchema(def.config) && Object.keys(patch).some((key) => !Object.hasOwn(value, key)))
      throw new TypeError('含有插件未声明的配置项')
    const changes = normalizedOverrides(patch, value)
    if (!instance)
      return normalizePluginEdit(
        def,
        previous,
        mergePluginSettings(previous, changes, def.settings ?? []),
      )
    const rows = Array.isArray(previous.instances) ? previous.instances : []
    const index = rows.findIndex((row) => isObj(row) && (row.id ?? row.name) === instance)
    if (index < 0) throw new Error('插件实例已移除')
    return {
      ...previous,
      instances: rows.map((row, i) =>
        i === index
          ? { ...row, config: mergePluginSettings(row.config ?? {}, changes, def.settings ?? []) }
          : row,
      ),
    }
  }
  return { settings, update }
}
