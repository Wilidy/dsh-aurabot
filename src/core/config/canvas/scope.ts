import { siblingOrder } from './placement.ts'
import type { CanvasTree, CanvasInstance } from './types.ts'
import { validTarget, type ChannelSelection, type BotSelection } from '../shape/targets.ts'

export type ScopeTree = Pick<CanvasTree, 'rootId' | 'groups' | 'instances'>
export const scopeKey = (row: Pick<CanvasInstance, 'moduleId' | 'instance'>) =>
  row.instance ? row.moduleId + '@' + row.instance : row.moduleId

export function scopedValues(cfg: any, row?: CanvasInstance) {
  if (!row) return
  const base = cfg?.ext?.[row.moduleId]
  if (!row.instance) return base
  return base?.instances?.find?.(item => (item.id ?? item.name) === row.instance)?.config
}

export function botIdentity(target?: BotSelection) {
  return target ? JSON.stringify([target.adapterId, target.platform, target.selfId]) : ''
}

export function channelIdentity(target: ChannelSelection) {
  return JSON.stringify([botIdentity(target), target.type, target.guildId || '', target.channelId])
}

export function channelList(rule: any): ChannelSelection[] | undefined {
  if (rule?.field !== 'channel' || !['eq', 'in'].includes(rule.op) || Object.keys(rule).length !== 3) return
  const list = rule.op === 'eq' ? [rule.value] : rule.value
  if (Array.isArray(list) && list.length && list.every((v): v is ChannelSelection => validTarget('channel', v))) return list
}

export function sameChannel(a: ChannelSelection, b: ChannelSelection) {
  return botIdentity(a) === botIdentity(b) && a.type === b.type && a.channelId === b.channelId &&
    (!a.guildId || !b.guildId || a.guildId === b.guildId)
}

export const typeLabels = { group: '群聊', channel: '频道', private: '私聊' }
export const fieldLabels = { channel: '会话', bot: '机器人', userId: '用户 ID', type: '会话类型', platform: '平台', authority: '权限等级' }
export const opLabels = { eq: '等于', neq: '不等于', in: '属于', notIn: '不属于', gte: '不低于', lte: '不高于' }

export function ruleSummary(rule: any, depth = 0): string {
  if (!rule || depth > 5) return '查看条件'
  if (rule.not) return '排除（' + ruleSummary(rule.not, depth + 1) + '）'
  const items = rule.all || rule.any
  if (Array.isArray(items)) return items.slice(0, 3).map(r => ruleSummary(r, depth + 1))
    .join(rule.all ? ' 且 ' : ' 或 ') + (items.length > 3 ? ' 等 ' + items.length + ' 项' : '')
  const values = Array.isArray(rule.value) ? rule.value : [rule.value]
  const channels = channelList(rule)
  const count = values.length > 2 ? ' 等 ' + values.length + ' 项' : ''
  if (channels?.every(c => botIdentity(c) === botIdentity(channels[0]) && c.type === channels[0].type)) {
    const { platform, selfId, type } = channels[0]
    const ids = channels.slice(0, 2).map(c => (c.guildId ? c.guildId + ' / ' : '') + c.channelId)
    return platform + ' · ' + selfId + ' · ' + typeLabels[type] + ' ' + ids.join('、') + count
  }
  const labels = values.slice(0, 2).map(v => v?.selfId ? [v.platform, v.selfId, v.channelId].filter(Boolean).join(' / ') :
    rule.field === 'type' ? typeLabels[v] : typeof v === 'object' ? '' : v)
  return [fieldLabels[rule.field] || '条件', opLabels[rule.op], labels.join('、') + count].filter(Boolean).join(' ')
}

// Report only provably disjoint conjunctions. Never infer a match from a missing field.
export function ruleConflict(rule: any) {
  const sets = new Map<string, Set<unknown>>()
  const denied = new Map<string, Set<unknown>>()
  const channelSets: ChannelSelection[][] = []
  const excludedChannels: ChannelSelection[] = []
  const walk = (node: any, depth: number) => {
    if (!node || depth > 16) return
    if (Array.isArray(node.all)) {
      for (const child of node.all) walk(child, depth + 1)
      return
    }
    const { field, op, value } = node
    if (!Object.hasOwn(fieldLabels, field) || !Object.hasOwn(opLabels, op)) return
    const values: any[] = Array.isArray(value) ? value : [value]
    const intersect = (key: string, list: unknown[]) => {
      const prev = sets.get(key)
      sets.set(key, new Set(list.filter(v => !prev || prev.has(v))))
    }
    if (field === 'authority') {
      const levels = [0, 1, 2, 3, 4, 5]
      if (op === 'gte' || op === 'lte') return intersect(field, levels.filter(n => op === 'gte' ? n >= value : n <= value))
    }
    const target = field === 'channel' || field === 'bot'
    if (target && !values.every(v => validTarget(field, v))) return
    if (op === 'neq' || op === 'notIn') {
      if (field === 'channel') excludedChannels.push(...values)
      else denied.set(field, new Set([...(denied.get(field) ?? []), ...(target ? values.map(botIdentity) : values)]))
      return
    }
    if (target) {
      intersect('bot', values.map(botIdentity))
      intersect('platform', values.map(v => v.platform))
      if (field === 'channel') {
        channelSets.push(values)
        intersect('type', values.map(v => v.type))
        intersect('channel', values.map(v => JSON.stringify([botIdentity(v), v.type, v.channelId])))
      }
    } else intersect(field, values)
  }
  walk(rule, 0)
  const conflict = (field: string) => fieldLabels[field] + '条件互斥，没有会话能同时满足'
  for (const [field, values] of sets)
    if (![...values].some(v => !denied.get(field)?.has(v))) return conflict(field)
  if (channelSets.length > 0 && (channelSets.length > 1 || denied.size || excludedChannels.length)) {
    // A channel without a guild matches every server. Keep a wildcard only while all lists have it.
    const byChannel = (v: ChannelSelection) => JSON.stringify([botIdentity(v), v.type, v.channelId])
    const include = (v: ChannelSelection) => !denied.get('bot')?.has(botIdentity(v)) &&
      !denied.get('type')?.has(v.type) && !denied.get('platform')?.has(v.platform)
    const guilds = (list: ChannelSelection[]) => {
      const result = new Map<string, Set<string>>()
      for (const v of list) {
        if (!include(v)) continue
        const key = byChannel(v)
        if (!result.has(key)) result.set(key, new Set())
        result.get(key)!.add(v.guildId || '')
      }
      return result
    }
    const allowed = channelSets.map(guilds)
    const excluded = guilds(excludedChannels)
    for (const key of sets.get('channel') as Set<string>) {
      const lists = allowed.map(map => map.get(key)).filter(ids => !ids?.has(''))
      const blocked = excluded.get(key)
      if (blocked?.has('')) continue
      if (!lists.length || (lists[0] && [...lists[0]].some(id =>
        !blocked?.has(id) && lists.every(ids => ids?.has(id))))) return ''
    }
    return conflict('channel')
  }
  return ''
}

export function groupPath(tree: ScopeTree, id: string) {
  const byId = new Map(tree.groups.map(g => [g.id, g]))
  const path: string[] = []
  for (let g = byId.get(id); g && path.length < byId.size; g = byId.get(g.parentId!)) path.unshift(g.id)
  return path
}

export function groupContents(tree: ScopeTree, id: string) {
  const ids = new Set([id])
  const children = new Map<string, string[]>()
  for (const g of tree.groups) if (g.parentId) {
    const list = children.get(g.parentId) || []
    list.push(g.id)
    children.set(g.parentId, list)
  }
  for (const group of ids) for (const child of children.get(group) || []) ids.add(child)
  return tree.instances.filter(row => ids.has(row.groupId))
}

// A shortcut may edit only a plain leaf. Custom branches stay editable in their original group.
export function personaAssignments(tree: ScopeTree, cfg: any, adapterId: string, platform?: string) {
  const groups = new Map(tree.groups.map(g => [g.id, g]))
  const byGroup = new Map<string, CanvasInstance[]>()
  const children = new Map<string, typeof tree.groups>()
  for (const g of tree.groups) if (g.parentId) {
    const siblings = children.get(g.parentId) || []
    siblings.push(g)
    children.set(g.parentId, siblings)
  }
  for (const item of tree.instances) {
    const list = byGroup.get(item.groupId) || []
    list.push(item)
    byGroup.set(item.groupId, list)
  }
  // A platform or user predicate can affect this login without naming the adapter.
  // Omit only branches whose positive constraints explicitly target another adapter.
  function applies(rule: any, depth = 0): boolean {
    if (!rule || depth > 16) return true
    if (Array.isArray(rule.all)) return rule.all.every(child => applies(child, depth + 1))
    if (Array.isArray(rule.any)) return rule.any.some(child => applies(child, depth + 1))
    if (!['eq', 'in'].includes(rule.op)) return true
    const values = Array.isArray(rule.value) ? rule.value : [rule.value]
    if (rule.field === 'platform' && platform) return values.includes(platform)
    if (rule.field === 'bot' || rule.field === 'channel') return values.some(v => v?.adapterId === adapterId)
    return true
  }
  // Match the sidebar's sibling order even after loading records from UUID-named files.
  const ordered: typeof tree.groups = []
  const stack = (children.get(tree.rootId) || []).sort(siblingOrder).reverse()
  while (stack.length && ordered.length < groups.size) {
    const group = stack.pop()!
    ordered.push(group)
    stack.push(...(children.get(group.id) || []).sort(siblingOrder).reverse())
  }
  return ordered.flatMap(group => {
    const rows = byGroup.get(group.id) || []
    const persona = rows.find(row => row.moduleId === 'persona')
    if (!persona || !group.parentId) return []
    const path = [group]
    while (path.length <= groups.size) {
      const parent = groups.get(path.at(-1)!.parentId!)
      if (!parent?.parentId) break
      path.push(parent)
    }
    const filters = path.flatMap(g => (byGroup.get(g.id) || []).filter(row => row.moduleId === 'filter'))
    const rule = scopedValues(cfg, filters[0])?.rule
    const channels = channelList(rule)
    const editable = group.parentId === tree.rootId && !group.sharedRoot && !children.has(group.id) &&
      rows.length === 2 && filters.length === 1 && filters[0].groupId === group.id &&
      !!channels && channels.every(v => v.adapterId === adapterId && botIdentity(v) === botIdentity(channels[0]))
    if (!filters.length || !filters.every(row => applies(scopedValues(cfg, row)?.rule))) return []
    const active = path.every(g => g.enabled) && persona.enabled !== false && filters.every(row => row.enabled !== false)
    return [{ group, channels: channels ?? [], personaId: scopedValues(cfg, persona)?.personaId, editable, active }]
  })
}
