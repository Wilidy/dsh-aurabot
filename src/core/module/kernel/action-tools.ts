import { instanceToolName } from './tool-instance.ts'
import { toolInputError } from '../../../tools/input-check.ts'
import {
  defineTool, stripAuraToolPrefix, withAuraToolPrefix, type JsonSchemaProp,
  type ToolDefinition, type ToolArgs, toolResultSchema,
} from '../../../tools/index.ts'
import type { ModuleRecord } from '../loader.ts'

type Action = { group: string; action: string; summary: string }
// Model-only bundles never change command names or the public plugin/bridge catalog.
// Keep always-on tools, local file operations and separate task boundaries independent.
const bundles = new Map<string, Map<string, Action>>()
function bundle(plugin: string, name: string, summary: string, children: string[] | Record<string, string>) {
  const map = bundles.get(plugin) ?? new Map<string, Action>()
  const items = Array.isArray(children) ? children.map(child => [child, child]) : Object.entries(children)
  for (const [child, action] of items) map.set(withAuraToolPrefix(child), { group: withAuraToolPrefix(name), action, summary })
  bundles.set(plugin, map)
}
bundle('chat-tools', 'chat_access', '会话白名单与拦截名单', ['chat_whitelist','chat_blacklist'])
bundle('chat-tools', 'chat_authority', '用户等级、临时授权与权限诊断', ['grant_user_authority','access_rules'])
bundle('chat-tools', 'chat_records', '聊天历史与关键词检索', ['chat_history','search_chatlog'])
bundle('chat-tools', 'chat_attachments', '读取文件、附件与合并转发', ['read_file','read_forward','workspace_attachment'])
bundle('owner-commands', 'chat_management', '聊天活跃度、思考档位、主动联系与会话重置', ['set_chat_activity','set_chat_effort','manage_proactive_contacts','reset_current_chat'])
bundle('gallery', 'gallery_actions', '查找、发送和管理图片', ['gallery_list','gallery_send','gallery_manage'])
bundle('stickers', 'sticker_lookup', '检索表情与素材详情', ['list_stickers','sticker_detail'])
bundle('stickers', 'sticker_edit', '导入、编辑与删除表情', ['edit_sticker','delete_sticker','import_stickers'])
bundle('memory', 'memory_people', '人物查询、聊天印象与群活跃情况', ['lookup_person','chat_impression','group_activity'])
bundle('meme-wiki', 'meme_actions', '查询与记录梗', ['lookup_meme','record_meme'])
bundle('autotelic', 'autotelic_proposals', '提出计划和发言建议', ['autotelic_propose','autotelic_propose_say'])
bundle('gif-to-grid', 'video', '视频分镜、按时间补看、字幕与按需转写', {
  video_info: 'info', read_bilibili_video: 'read', video_frame: 'frame', video_zoom: 'zoom',
  video_subtitle: 'subtitle', video_transcribe: 'transcribe', video_ocr: 'ocr',
})

export function modelAction(rec: ModuleRecord, base: string) {
  if (rec.source !== 'builtin') return
  const info = bundles.get(rec.moduleId)?.get(base)
  if (!info || !rec.instance) return info
  return { ...info, group: instanceToolName(info.group, rec) }
}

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
  modelBundle?: boolean
}

export interface ToolInfo {
  name: string
  summary?: string
  always?: boolean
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
  publish: Publish, single: (item: T, name: string) => T, combine: (bucket: Bucket<T>) => T, model = false,
) {
  const groups = new Map<ModuleRecord, Map<string, Bucket<T>>>()
  const result: T[] = []
  for (const entry of entries) {
    const { rec, base } = identify(entry)
    const info = actions(rec).get(base) ?? (model && modelAction(rec, base))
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

function groupSummary(size: number, first: Pick<ToolInfo, 'summary' | 'description'>, summary: string) {
  return size === 1 ? first.summary || first.description?.split(/[。；\n]/u)[0] || summary : summary
}

// The panel needs the same grouped names and descriptions as a new turn, without creating
// executable tools, advancing a room or retaining its most recently expanded schemas.
export interface ToolBrief extends Pick<ToolInfo, 'name' | 'summary' | 'description' | 'always'> {
  shortNames: string[]
  modelBundle?: boolean
}
export function actionPreview(rec: ModuleRecord, items: ToolInfo[], publish: Publish) {
  const briefs: ToolBrief[] = items.map(({ name, summary, description, always }) => ({
    name, summary, description, always, shortNames: [stripAuraToolPrefix(name)],
  }))
  return groupTools<ToolBrief>(briefs, item => ({ rec, base: item.name }), publish,
    (item, name) => ({ ...item, name }),
    ({ name, members, summary }) => ({
      name,
      summary: groupSummary(members.length, members[0].entry, summary),
      shortNames: members.flatMap(m => m.entry.shortNames),
      modelBundle: !actions(rec).has(members[0].entry.name) && !!modelAction(rec, members[0].entry.name),
    }), true)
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

export function actionEntries(entries: ToolEntry[], publish: Publish, model = false): ToolEntry[] {
  return groupTools<ToolEntry>(entries, entry => entry, publish, entry => entry, ({ rec, name, summary, members }) => {
    const first = members[0].entry
    const custom = model && !actions(rec).has(first.base) && modelAction(rec, first.base)
    const base = custom ? custom.group : actionName(rec, first.base)
    const byAction = new Map(members.map(({ action, entry }) => [action, entry]))
    const select = (args: ToolArgs) =>
      typeof args?.actions === 'string' ? byAction.get(args.actions) : undefined
    const tool = defineTool({
      name,
      argumentDenial: args => select(args)?.tool.argumentDenial?.(args),
      summary: groupSummary(members.length, first.tool, summary),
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
      rec, base, tool, modelBundle: !!custom, uuid: first.uuid, members: members.map(m => m.entry),
      active: () => publish(rec, base) === name && members.every(m => m.entry.active()),
    }
  }, model)
}

export function childNames(entry: ToolEntry) {
  return (entry.members ?? [entry]).map(member => stripAuraToolPrefix(member.base))
}
