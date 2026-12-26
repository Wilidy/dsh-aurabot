import type { DynamicOptions } from '../../../src/core/config/shape/schema.ts'

interface Field {
  dynamic?: DynamicOptions & { source: string }
  key: string
  type: string
  label?: string
  branches?: Field[]
  flags?: Record<string, number>
  literal?: unknown
  collapsed?: boolean
  disabled?: boolean
  required?: boolean
  role?: string
  rows?: [number, number]
  hint?: string
  placeholder?: string
  min?: number
  max?: number
  step?: number
  default?: unknown
  options?: (string | { value: string | number | boolean; label?: string; disabled?: boolean })[]
  item?: Field
  fields?: Field[]
  visibleWhen?: string
  hidden?: boolean
}
export interface Props {
  tableCell?: boolean
  siblings?: object
  field: Field
  accounts?: {
    id: string
    platform: string
    selfId?: string
    appId?: string
    nickname?: string
    enabled?: boolean
  }[]
  value: unknown
  onChange: (value: unknown) => void
  moduleId?: string
  instanceId?: string
  stepKey?: string | number | null
  saved?: boolean
  savedValue?: unknown
  onUndo?: () => void
  modifiedOverride?: boolean
  onReset?: () => void
}

export function initial(field: Field): unknown {
  if (field.default !== undefined) return structuredClone(field.default)
  if (field.dynamic?.source === 'aurabot.bot' || field.dynamic?.source === 'aurabot.channel' || field.role === 'filter-rule') return undefined
  if (field.type === 'dict') return {}
  if (field.type === 'bitset') return 0
  if (field.type === 'constant') return field.literal
  if (field.type === 'tuple') return field.branches.map(initial)
  if (field.type === 'variant') return field.branches?.length ? initial(field.branches[0]) : ''
  if (field.item) return []
  if (field.fields) return Object.fromEntries(field.fields.map((f) => [f.key, initial(f)]))
  if (field.type === 'boolean' || field.type === 'switch') return false
  if (field.type === 'number') return field.min ?? 0
  if (field.type === 'select') {
    const option = field.options?.[0]
    return typeof option === 'string' ? option : (option?.value ?? '')
  }
  return ''
}

export function matches(field: Field, value: unknown): boolean {
  if (field.type === 'constant') return value === field.literal
  if (field.fields)
    return (
      !!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      field.fields.every((f) => f.type !== 'constant' || value[f.key] === f.literal)
    )
  if (field.type === 'dict') return !!value && typeof value === 'object' && !Array.isArray(value)
  if (field.item || field.type === 'tuple') return Array.isArray(value)
  if (field.type === 'boolean' || field.type === 'number') return typeof value === field.type
  return typeof value === 'string'
}
