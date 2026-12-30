import { redact } from '../core/support/log/redact.ts'

export interface JsonSchemaProp {
  type?: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object'
  description?: string
  items?: JsonSchemaProp
  enum?: string[]
  [key: string]: unknown
}

export type ToolArgs = Record<string, unknown>

export type ToolExec = unknown

export interface ToolContentBlock {
  type: string
  text?: string
  [key: string]: unknown
}

export type ToolResult = unknown

function defaultToolText(value: ToolResult): string {
  if (value == null) return '✓'
  let data = value
  if (typeof value === 'object' && !Array.isArray(value)) {
    const { ok, message, ...fields } = value as Record<string, unknown>
    const label = typeof message === 'string' && message.trim() ? message : ''
    if (ok === false) return '✗ ' + (label || '没成功')
    if (label) return label
    if (!Object.keys(fields).length) return '✓'
    data = fields
  }
  const serialized = typeof data === 'string' ? data : JSON.stringify(data, (key, item) =>
    /(?:password|passwd|secret|token|authorization|cookie|api[_-]?key|private[_-]?key)$/i.test(key)
      ? '***' : item)
  const text = redact(serialized)
  const suffix = '…（结果已截断）'
  return text.length > 4000 ? text.slice(0, 4000 - suffix.length) + suffix : text || '✓'
}

export interface DefineToolOptions {
  /** Deny a protected argument before a hidden field becomes a generic schema error. */
  argumentDenial?: (args: ToolArgs) => string | undefined
  summary?: string
  always?: boolean
  outputSchema?: Record<string, unknown>
  name: string
  description: string
  properties?: Record<string, JsonSchemaProp>
  required?: string[]
  execute: (args: ToolArgs, exec?: ToolExec) => ToolResult | Promise<ToolResult>
  render?: (args: ToolArgs, value: ToolResult) => ToolContentBlock[]

  slow?: string | ((args: ToolArgs) => string | undefined)
}

export const AURA_TOOL_PREFIX = 'aura-tool-'

export function withAuraToolPrefix(name: string): string {
  const clean = String(name || '').trim()
  if (!clean) return ''
  return clean.startsWith(AURA_TOOL_PREFIX) ? clean : AURA_TOOL_PREFIX + clean
}

export function stripAuraToolPrefix(name: string): string {
  const clean = String(name || '').trim()
  return clean.startsWith(AURA_TOOL_PREFIX) ? clean.slice(AURA_TOOL_PREFIX.length) : clean
}

export function toolResultSchema(fields: Record<string, JsonSchemaProp> = {}) {
  return {
    type: 'object',
    additionalProperties: true,
    properties: {
      ok: { type: 'boolean', description: '是否执行成功' },
      message: { type: 'string', description: '结果说明或失败原因' },
      ...fields,
    },
  }
}

export interface ToolDefinition {
  argumentDenial?: DefineToolOptions['argumentDenial']
  summary?: string
  always?: boolean
  name: string
  description: string
  slow?: string | ((args: ToolArgs) => string | undefined)
  parameters: {
    type: 'object'
    properties: Record<string, JsonSchemaProp>
    required: string[]
    additionalProperties: false
  }
  output: {
    schema: Record<string, unknown>
    render: (args: ToolArgs, value: ToolResult) => ToolContentBlock[]
  }
  execute: (args?: ToolArgs, exec?: ToolExec) => Promise<ToolResult>
}

export function defineTool({
  name,
  description,
  properties = {},
  required = [],
  execute,
  render,
  slow,
  summary,
  always,
  argumentDenial,
  outputSchema,
}: DefineToolOptions): ToolDefinition {
  const parameters = {
    type: 'object' as const,
    properties,
    required,
    additionalProperties: false as const,
  }
  const prefixedName = withAuraToolPrefix(name)
  return {
    name: prefixedName,
    ...(summary ? { summary } : {}),
    ...(always ? { always: true } : {}),
    ...(argumentDenial ? { argumentDenial } : {}),
    description,

    ...(slow ? { slow } : {}),
    parameters,
    output: {
      schema: outputSchema ?? toolResultSchema(),
      render: render ?? ((_args, value) => [{ type: 'text', text: defaultToolText(value) }]),
    },
    async execute(args, exec) {
      try {
        const r = await execute(args || {}, exec)
        return JSON.parse(JSON.stringify(r ?? { ok: true })) as ToolResult
      } catch (error) {
        return { ok: false, message: String(error instanceof Error ? error.message : error) }
      }
    },
  }
}

export const str = (description: string): JsonSchemaProp => ({ type: 'string', description })
export const int = (description: string): JsonSchemaProp => ({ type: 'integer', description })
export const bool = (description: string): JsonSchemaProp => ({ type: 'boolean', description })
