import { toolInputError } from '../../../tools/input-check.ts'
import {
  defineTool, stripAuraToolPrefix, withAuraToolPrefix, type JsonSchemaProp,
  type ToolDefinition, type ToolArgs, toolResultSchema,
} from '../../../tools/index.ts'
import type { ModuleRecord } from '../loader.ts'

type Action = { group: string; action: string; summary: string }
const declarations = new WeakMap<ModuleRecord, Map<string, Action>>()

function actions(rec: ModuleRecord) {
  const cached = declarations.get(rec)
  if (cached) return cached
  const index = new Map<string, Action>()
  for (const [key, spec] of Object.entries(rec.def.toolGroups ?? {})) {
    const group = withAuraToolPrefix(key)
    if (!/^[\w-]{1,64}$/.test(group) || !spec?.actions || typeof spec.summary !== 'string' || !spec.summary.trim())
      throw Error('工具分组声明无效 ' + key)
    for (const [action, child] of Object.entries(spec.actions)) {
      if (!action.trim() || typeof child !== 'string' || !child.trim())
        throw Error('工具操作声明无效 ' + key)
      const name = withAuraToolPrefix(child)
      if (index.has(name)) throw Error('重复的子工具 ' + name)
      index.set(name, { group, action, summary: spec.summary })
    }
  }
  declarations.set(rec, index)
  return index
}

export function actionName(rec: ModuleRecord, name: string) {
  return actions(rec).get(name)?.group ?? name
}

export interface ToolEntry {
  rec: ModuleRecord
  tool: ToolDefinition
  base: string
  uuid?: string
  active: () => boolean
  members?: ToolEntry[]
}

export interface ToolInfo {
  name: string
  description?: string
  aliases?: string[]
  input?: Partial<ToolDefinition['parameters']>
  output?: Record<string, unknown>
}

type Publish = (rec: ModuleRecord, name: string) => string
type Member<T> = { action: string; entry: T }
type Bucket<T> = { rec: ModuleRecord; name: string; summary: string; members: Member<T>[] }

function groupTools<T>(
  entries: T[], identify: (item: T) => { rec: ModuleRecord; base: string },
  publish: Publish, single: (item: T, name: string) => T, combine: (bucket: Bucket<T>) => T,
) {
  const groups = new Map<ModuleRecord, Map<string, Bucket<T>>>()
  const result: T[] = []
  for (const entry of entries) {
    const { rec, base } = identify(entry)
    const info = actions(rec).get(base)
    if (!info) {
      result.push(single(entry, publish(rec, base)))
      continue
    }
    let buckets = groups.get(rec)
    if (!buckets) groups.set(rec, buckets = new Map())
    let bucket = buckets.get(info.group)
    if (!bucket) {
      bucket = { rec, name: publish(rec, info.group), summary: info.summary, members: [] }
      buckets.set(info.group, bucket)
    }
    bucket.members.push({ action: info.action, entry })
  }
  for (const buckets of groups.values())
    for (const bucket of buckets.values()) result.push(combine(bucket))
  return result
}

function mergeField(previous: JsonSchemaProp | undefined, field: JsonSchemaProp) {
  if (!previous || JSON.stringify(previous) === JSON.stringify(field)) return field
  const { description, ...before } = previous
  const { description: next, ...after } = field
  if (JSON.stringify(before) === JSON.stringify(after)) {
    const labels = new Set([...(description?.split('；') ?? []), next].filter(Boolean))
    return { ...before, description: [...labels].join('；') }
  }
  const options = Array.isArray(previous.anyOf) ? previous.anyOf : [previous]
  if (options.some(option => JSON.stringify(option) === JSON.stringify(field))) return previous
  return { anyOf: [...options, field] }
}

function schema<T>(members: Member<T>[], read: (item: T) => {
  parameters?: Partial<ToolDefinition['parameters']>; description?: string
}) {
  const properties: Record<string, JsonSchemaProp> = {
    actions: { type: 'string', enum: members.map(m => m.action), description: '选择一项操作' },
  }
  let common: string[] | undefined
  const lines = members.map(({ action, entry }) => {
    const { parameters, description } = read(entry)
    const required = parameters?.required ?? []
    common = common?.filter(key => required.includes(key)) ?? required
    const fields = Object.entries(parameters?.properties ?? {}).map(([key, field]) => {
      if (key === 'actions') throw Error('子工具不能使用分组保留参数 actions')
      const previous = Object.hasOwn(properties, key) ? properties[key] : undefined
      properties[key] = mergeField(previous, field)
      return required.includes(key) ? key : key + '?'
    })
    return action + '(' + fields.join(', ') + ') ' + (description ?? '')
  })
  return {
    description: '每次调用一项，? 表示可选参数。\n' + lines.join('\n'),
    properties, required: ['actions', ...(common ?? [])],
  }
}

export function actionCatalog(rec: ModuleRecord, items: ToolInfo[], publish: Publish) {
  return groupTools<ToolInfo>(items, item => ({ rec, base: item.name }), publish,
    (item, name) => ({ ...item, name }),
    ({ name, members }) => {
      const { description, ...params } = schema(members, item => ({
        parameters: item.input, description: item.description,
      }))
      return {
        name, description, aliases: members.map(m => m.entry.name),
        input: { type: 'object' as const, additionalProperties: false as const, ...params },
        output: toolResultSchema(),
      }
    })
}

export function actionEntries(entries: ToolEntry[], publish: Publish): ToolEntry[] {
  return groupTools<ToolEntry>(entries, entry => entry, publish, entry => entry, ({ rec, name, summary, members }) => {
    const first = members[0].entry
    const base = actionName(rec, first.base)
    const byAction = new Map(members.map(({ action, entry }) => [action, entry]))
    const select = (args: ToolArgs) =>
      typeof args?.actions === 'string' ? byAction.get(args.actions) : undefined
    const tool = defineTool({
      name,
      summary: members.length === 1
        ? first.tool.summary || first.tool.description?.split(/[。；\n]/u)[0] || summary
        : summary,
      ...schema(members, entry => entry.tool),
      slow: members.some(m => m.entry.tool.slow) ? args => {
        const slow = select(args)?.tool.slow
        return typeof slow === 'function' ? slow(args) : slow
      } : undefined,
      execute(args, exec) {
        const member = select(args)
        if (!member?.active()) return { ok: false, message: '当前操作不可用，请重新查看工具。' }
        const { actions, ...input } = args
        const error = toolInputError(input, member.tool.parameters)
        if (error) return { ok: false, message: error }
        return member.tool.execute(input, exec)
      },
      render(args, value) {
        const member = select(args)
        if (!member) return [{ type: 'text', text: '未选择可用操作。' }]
        const { actions, ...input } = args
        return member.tool.output.render(input, value)
      },
    })
    return {
      rec, base, tool, uuid: first.uuid, members: members.map(m => m.entry),
      active: () => publish(rec, base) === name && members.every(m => m.entry.active()),
    }
  })
}

export function childNames(entry: ToolEntry) {
  return (entry.members ?? [entry]).map(member => stripAuraToolPrefix(member.base))
}
