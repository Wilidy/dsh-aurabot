import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { combine, transaction, type Entry, type Parts } from './settings-transaction.ts'
import { loadTree } from '../canvas/storage.ts'
import { appendOrder } from '../canvas/placement.ts'
import { bindInstances, indexTree, type CanvasTree, type CanvasInstance } from '../canvas/tree.ts'
import { botIdentity, channelList, personaAssignments, ruleConflict, sameChannel, scopeKey } from '../canvas/scope.ts'
import { compileCondition } from '../shape/condition.ts'

export type ScopeEdit = {
  type: 'scope'
  parentId?: string
  id?: string
  label: string
  rule: unknown
  personaId?: string
  allowOverrides?: boolean
}

export type ScopeSaver = (change: ScopeEdit | { restore: GroupSnapshot }, revision: number) =>
  { groupId: string; touched: string[]; snapshot?: GroupSnapshot }

export type GroupSnapshot = {
  tree: CanvasTree
  previous?: Parts
  written?: Parts
  adapter?: { key: string; value: any; written: any }
}

const outdated = () => Error('分组或设置已更新，请刷新后再操作')
const moduleKey = (id: string) => 'plugin-' + encodeURIComponent(id)

function nameOf(label: string) {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 100)
    throw Error('请填写 1 到 100 个字的分组名称')
  return label.trim()
}

// The filter and its consumers must enter the tree in the same journal entry.
// A half-created group would receive events outside the selected conversations.
export function editScope(command: ScopeEdit | { restore: GroupSnapshot }, revision: number) {
  return transaction((dir, apply, read, mapping) => {
    const entries = mapping()
    const current = loadTree(dir, entries)
    if (!current || current.revision !== revision) throw outdated()
    const stored = read()
    const changes: Parts = Object.create(null)
    const preferred: Entry[] = []
    if ('restore' in command) {
      const { tree, previous = {}, written = {}, adapter } = command.restore
      for (const key of Object.keys(previous)) {
        if (!isDeepStrictEqual(stored[key] ?? null, written[key])) throw outdated()
        changes[key] = previous[key]
      }
      if (adapter) {
        const chat = stored.global?.adapterChat
        if (!isDeepStrictEqual(chat?.[adapter.key], adapter.written)) throw outdated()
        changes.global = { ...stored.global, adapterChat: { ...chat, [adapter.key]: adapter.value } }
      }
      apply(changes, [], [], tree)
      return { raw: combine(read()), groupId: '', touched: Object.keys(previous).map(key => key.slice(7)) }
    }
    const label = nameOf(command.label)
    compileCondition(command.rule, new Set(entries.map(e => e.uuid)))
    const conflict = ruleConflict(command.rule)
    if (conflict) throw Error(conflict)
    const cfg = combine(stored)
    const editing = !!command.id
    const groupId = command.id || randomUUID()
    let tree = structuredClone(current)
    const previous: Parts = Object.create(null)
    const snapshot: GroupSnapshot = { tree: current, previous, written: Object.create(null) }
    const members = tree.instances.filter(row => row.groupId === groupId)
    const scoped = command.personaId !== undefined
    if (scoped) {
      const channels = channelList(command.rule)
      if (!channels?.length || channels.some(c => botIdentity(c) !== botIdentity(channels[0])))
        throw Error('请选择同一台机器人的会话')
      const account = channels[0]
      const adapter = tree.instances.find(i => i.id === account.adapterId)
      if (!adapter) throw Error('找不到对应的适配器')
      const assigned = personaAssignments(tree, cfg, adapter.id)
      if (command.id && !assigned.some(r => r.group.id === groupId && r.editable && r.active &&
          botIdentity(r.channels[0]) === botIdentity(account))) throw Error('分组已变化，请在原分组中编辑')
      for (const row of assigned) {
        if (!row.active || row.group.id === groupId || !row.editable) continue
        if (channels.some(a => row.channels.some(b => sameChannel(a, b))))
          throw Error('已分配给「' + row.group.label + '」，请先编辑原分组')
      }
      const key = scopeKey(adapter)
      const existing = stored.global?.adapterChat?.[key]
      if (existing?.personaId && existing.personaMode !== 'default') {
        if (!command.allowOverrides) throw Error('适配器已固定使用人格，请先切换到默认使用')
        const written = { ...existing, personaMode: 'default' }
        snapshot.adapter = { key, value: existing, written }
        changes.global = { ...stored.global, adapterChat: { ...stored.global.adapterChat, [key]: written } }
      }
    }
    if (!command.id) {
      const parentId = scoped ? tree.rootId : command.parentId ?? tree.rootId
      const siblings = indexTree(tree).children.get(parentId)
      if (!siblings) throw Error('找不到上级分组')
      tree.groups.push({ id: groupId, parentId, label, enabled: true, order: appendOrder(siblings) })
    } else {
      const group = tree.groups.find(g => g.id === groupId)
      if (!group?.parentId || group.sharedRoot) throw Error('不能通过快捷入口修改根分组')
      if (scoped) group.label = label
    }
    function write(id: 'filter' | 'persona', patch: Parts) {
      const key = moduleKey(id)
      previous[key] = stored[key] ?? null
      const part = changes[key] = structuredClone(stored[key] ?? {
        id, state: { enabled: true, baseDisabled: true, baseEnabled: false, copiesOnly: true },
        sections: {}, settings: { instances: [] },
      })
      if (part.state?.removed || (part.state?.enabled === false && !part.state.copiesOnly))
        throw Error((id === 'filter' ? '过滤器' : '人格') + '已停用，请先检查插件开关')
      const settings = part.settings ??= {}
      const found = members.filter(r => r.moduleId === id)
      if (found.length > 1) throw Error('存在多个过滤器，请在原分组中编辑')
      const row: CanvasInstance | undefined = found[0]
      if (row) {
        if (row.enabled === false) throw Error('请先启用分组内的' + (id === 'filter' ? '过滤器' : '人格'))
        if (!row.instance) Object.assign(settings, patch)
        else {
          const copy = settings.instances?.find(item => (item.id ?? item.name) === row.instance)
          if (!copy) throw outdated()
          copy.config = { ...copy.config, ...patch }
        }
        return
      }
      if (editing && scoped) throw outdated()
      const uuid = randomUUID()
      const rows = settings.instances ??= []
      if (!Array.isArray(rows)) throw Error('插件实例配置不完整')
      rows.push({ id: uuid, config: patch, detached: true, enabled: true })
      preferred.push({ id, instance: uuid, uuid })
    }
    write('filter', { rule: structuredClone(command.rule) })
    if (scoped) write('persona', { personaId: command.personaId })
    if (preferred.length) {
      tree = bindInstances(tree, [...entries, ...preferred])
      let order = appendOrder(members)
      for (const entry of preferred) {
        const row = tree.instances.find(item => item.id === entry.uuid)!
        Object.assign(row, { groupId, order: order++, enabled: true })
      }
    }
    apply(changes, preferred, [], tree)
    const saved = read()
    for (const key of Object.keys(previous)) snapshot.written![key] = saved[key] ?? null
    return { raw: combine(saved), groupId, snapshot, touched: Object.keys(previous).map(key => key.slice(7)) }
  }, id => id === 'filter' || id === 'persona')
}
