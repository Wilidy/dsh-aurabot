import { randomUUID } from 'node:crypto'
import { str, bool } from '../../../src/tools/index.ts'
import { configRevision } from '../../../src/core/config/state/persist.ts'
import { isGroupPlugin } from '../../../src/core/config/canvas/placement.ts'
import { diagnose } from '../../../src/core/config/access-policy.ts'
import { conversation, targetText, type ChannelSelection } from '../../../src/core/config/shape/targets.ts'
import { botIdentity, channelIdentity, channelList, sameChannel, scopeKey, scopedValues } from '../../../src/core/config/canvas/scope.ts'

export const scopeActions = ['groups', 'inspect', 'create', 'assign', 'remove', 'move', 'test', 'enable', 'undo']
export const scopeFields = {
  scope_id: str('插件分组 UUID，由 groups 查询。inspect 可查根目录。'),
  label: str('create 新分组名'),
  channel_ids: { type: 'array' as const, items: str('会话原始 ID'), minItems: 1, maxItems: 512,
    description: '当前机器人会话 ID 列表，保留前导零。test 只填一个。' },
  kind: { ...str('会话类型，默认 group'), enum: ['group', 'channel', 'private'] },
  guild_id: str('频道所属服务器 ID'),
  user_id: str('test 按指定用户测试'),
  persona_id: str('create 可指定人格卡 ID'),
  instance_id: str('move 移动已有的单份插件配置，填 inspect 返回的实例 UUID'),
  enabled: bool('enable 启用或停用分组'),
  preview: bool('仅预览，不修改'),
  confirm: str('影响其他设置时，确认用户意图后原样传入上次预览的确认码。undo 填撤销码。'),
}
const unused = (args, fields: string[]) => Object.keys(args).some(k => !fields.includes(k) && k !== 'action')
const fail = (message: string) => ({ ok: false, changed: false, message })
const noop = (message: string) => ({ ok: true, changed: false, message })
const validId = (v: unknown): v is string => targetText(v) && v.length <= 512 && !/[\r\n\0]/.test(v)
const changing = ['preview', 'confirm']
const conversationFields = ['channel_ids', 'kind', 'guild_id']
const fields = {
  groups: ['offset'], inspect: ['scope_id', 'offset'], test: [...conversationFields, 'user_id'],
  create: [...changing, ...conversationFields, 'label', 'persona_id'],
  assign: [...changing, ...conversationFields, 'scope_id'], remove: [...changing, ...conversationFields, 'scope_id'],
  enable: [...changing, 'scope_id', 'enabled'], move: [...changing, 'scope_id', 'instance_id'], undo: ['confirm'],
}
type Ticket = { signature: string; value: string; expires: number }
const previews = new WeakMap<object, Ticket>()
const undos = new WeakMap<object, Ticket>()

export async function scopeOperation(env, { bot, chat, scope, args, permitted }) {
  const { action, scope_id, confirm, preview, kind = 'group', guild_id, offset = 0 } = args
  if (!env.scopeControl || !Object.hasOwn(fields, action) || unused(args, fields[action]) ||
      (preview !== undefined && typeof preview !== 'boolean') || (confirm !== undefined && !validId(confirm)) ||
      !Number.isSafeInteger(offset) || offset < 0) return fail('分组操作参数不完整，未修改。')
  const cfg = env.root.config
  if (!permitted(cfg) || bot.status !== 'online' || !bot.selfId || bot.platform !== scope.platform || bot.id !== scope.botId)
    return fail('当前账号或管理权限已变化。')
  const api = env.scopeControl()
  const { tree, filters } = api
  if (!api.online(scope.platform, scope.botId, bot.selfId)) return fail('登录账号已变化，请重新发起请求。')
  const adapterId = api.adapterUuid(scope.platform, scope.botId)
  const adapter = tree.instances.find(i => i.id === adapterId)
  if (!adapter || !api.isAdapter(adapter.moduleId) || adapter.moduleId === 'adapter-sandbox')
    return fail('未找到当前机器人的适配器配置。')
  const login = { adapterId, platform: scope.platform, selfId: bot.selfId }
  const identity = JSON.stringify([chat.userId, botIdentity(login)])
  const parents = new Set(tree.groups.map(g => g.parentId))
  const members = new Map<string, typeof tree.instances>()
  for (const item of tree.instances) {
    const group = members.get(item.groupId) || []
    group.push(item)
    members.set(item.groupId, group)
  }
  const eligible = row => {
    if (row.parentId !== tree.rootId || row.sharedRoot || parents.has(row.id)) return
    const contents = members.get(row.id) || []
    const rules = contents.filter(r => r.moduleId === 'filter')
    if (rules.length !== 1 || rules[0].enabled === false || contents.some(r => api.isAdapter(r.moduleId) || r.moduleId === 'chat')) return
    const list = channelList(scopedValues({ ext: { filter: filters } }, rules[0])?.rule)
    if (list?.length && list.every(v => botIdentity(v) === botIdentity(login)))
      return { row, list, contents }
  }
  const group = tree.groups.find(g => g.id === scope_id)
  const selected = group && eligible(group)
  const page = (rows, title) => {
    if (offset && offset >= rows.length) return fail('列表已变化，请从头查询。')
    const items = rows.slice(offset, offset + 12)
    const next = rows.length > offset + items.length ? offset + items.length : null
    return { ok: true, changed: false, next_offset: next,
      message: [title, ...items, next !== null && 'next_offset=' + next].filter(Boolean).join('\n') }
  }
  const movable = r => !api.isAdapter(r.moduleId) && !api.isCoreModule(r.moduleId) && isGroupPlugin(r.moduleId)
  if (action === 'groups') {
    return page(tree.groups.map(eligible).filter(Boolean).map(({ row, list, contents }) =>
      row.label + ' · ' + row.id + ' · ' + (row.enabled ? '启用' : '停用') + ' · ' + list.length +
      ' 个会话，' + (contents.length - 1) + ' 份配置'), '可管理的当前机器人会话分组。根目录 ' + tree.rootId +
      '。自定义条件、跨机器人和嵌套分组请在控制台查看。')
  }
  if (action === 'inspect' && (selected || scope_id === tree.rootId)) {
    const rows = tree.instances.filter(i => i.groupId === scope_id && (movable(i) || (selected && i.moduleId === 'persona')))
    return page([...rows.map(i => scopeKey(i) + ' · ' + i.id + (movable(i) ? '' : ' · 人格配置')),
      ...(selected?.list || []).map(c => c.type + ' · ' + c.channelId + (c.guildId ? ' · ' + c.guildId : ''))], group.label)
  }
  let channels: ChannelSelection[] = []
  if (fields[action].includes('channel_ids')) {
    const ids = args.channel_ids
    if (!conversation(kind) || !Array.isArray(ids) || !ids.length || ids.length > 512 ||
        !ids.every(validId) || (guild_id !== undefined && (kind !== 'channel' || !validId(guild_id))))
      return fail('请提供确定的会话类型与原始 ID，不能猜测或批量使用通配符。')
    channels = [...new Set<string>(ids)].map(channelId => ({ ...login, type: kind, channelId, ...(guild_id && { guildId: guild_id }) }))
  }
  if (action === 'test') {
    const id = channels[0].channelId
    const userId = kind === 'private' ? id : args.user_id
    if (channels.length !== 1 || (args.user_id !== undefined && (!validId(args.user_id) || args.user_id !== userId)))
      return fail('一次只能检查一个会话和一名用户。')
    const access = userId && diagnose(cfg, env.services.get('identity-directory'),
      { ...scope, channelId: kind === 'private' ? undefined : id, userId }, scopeKey(adapter), kind)
    const data = api.inspect({ bot, ...scope, type: kind, channelId: id, target: { ...scope, type: kind, id },
      userId, guildId: guild_id, authority: access?.rank })
    const active = tree.groups.filter(g => data.groups.includes(g.id)).map(g => g.label)
    const gate = !data.allowed ? '入口过滤器拦截' : !access ? '未提供用户，未检查个人权限' :
      !access.admitted ? access.stages.find(s => !s.allowed)?.label :
      access.decisions.find(d => d.feature === 'chat')?.allowed === false ? '聊天权限受限' : '准入通过'
    return noop([gate, '匹配分组 ' + (active.join('、') || '无'), '匹配 ' + data.instances.length + ' 份配置',
      ...data.chats.map(c => '人格 ' + (c.personaId || '未启用') + ' · 模型 ' + (c.model || '未指定')),
      !data.chats.length && '无匹配聊天服务'].filter(Boolean).join('。'))
  }
  let change: any
  let description = ''
  let needsConfirmation = false
  const rule = value => ({ field: 'channel', op: 'in', value })
  if (action === 'undo') {
    const ticket = undos.get(env)
    if (!ticket || ticket.expires < Date.now() || ticket.signature !== identity || ticket.value !== confirm)
      return fail('撤销码不存在、已过期或不属于当前账号。')
    change = { type: 'undo', token: confirm }
    description = '撤销上次分组修改'
  } else if (action === 'create') {
    if (!validId(args.label) || args.label.length > 100 || (args.persona_id !== undefined && !validId(args.persona_id)))
      return fail('请指定分组名称并核对人格卡 ID。')
    if (tree.groups.some(g => g.label === args.label && eligible(g))) return fail('同名分组已存在，请先查看原分组。')
    const patch = cfg.adapterChat?.[scopeKey(adapter)]
    const fixed = !!(args.persona_id && patch?.personaId && patch.personaMode !== 'default')
    needsConfirmation = fixed || (!!args.persona_id && channels.length > 1)
    change = { type: 'scope', label: args.label, parentId: tree.rootId, rule: rule(channels),
      personaId: args.persona_id, allowOverrides: fixed }
    description = '创建「' + args.label + '」，限定 ' + channels.length + ' 个会话' +
      (args.persona_id ? '，人格 ' + args.persona_id : '') +
      (fixed ? '。将固定绑定改为默认使用，已有分组人格也会生效' : '')
  } else {
    if (!selected) return fail('请先用 groups 确认当前机器人可管理的分组，复杂条件请在控制台调整。')
    const { list, contents } = selected
    const count = contents.length - 1
    const toggle = (enabled: boolean) => {
      change = { type: 'update', id: group.id, enabled }
      description = (enabled ? '启用' : '停用') + '「' + group.label + '」及其 ' + count + ' 份配置'
      needsConfirmation = true
    }
    if (action === 'enable') {
      if (typeof args.enabled !== 'boolean') return fail('请明确启用还是停用。')
      if (group.enabled === args.enabled) return noop('开关未变化。')
      toggle(args.enabled)
    } else if (action === 'move') {
      const item = tree.instances.find(i => i.id === args.instance_id)
      if (!item || !movable(item) || item.groupId !== tree.rootId)
        return fail('仅可将根目录的普通插件配置移入当前分组。请先 inspect 查询实例 UUID。')
      change = { type: 'move', id: item.id, groupId: group.id }
      description = '将 ' + scopeKey(item) + ' 移入「' + group.label + '」，其余会话将不再使用这份配置'
      needsConfirmation = true
    } else {
      const targets = new Map(list.map(c => [channelIdentity(c), c]))
      const before = targets.size
      if (action === 'assign') {
        for (const c of channels) {
          if (list.some(v => sameChannel(v, c) && channelIdentity(v) !== channelIdentity(c)))
            return fail('服务器范围有重叠，请核对频道和服务器 ID。')
          targets.set(channelIdentity(c), c)
        }
      } else {
        if (!channels.every(c => targets.has(channelIdentity(c)))) return fail('目标不在分组中，请检查类型和服务器 ID。')
        for (const c of channels) targets.delete(channelIdentity(c))
      }
      if (targets.size === before) return noop('会话范围没有变化。')
      if (!targets.size) {
        if (!group.enabled) return noop('分组已停用。为保留过滤条件，最后一个会话未移除。')
        toggle(false)
        description += '。保留最后的会话条件，防止清空后全局生效'
      } else {
        const persona = contents.find(r => r.moduleId === 'persona')
        const personaId = persona && scopedValues(cfg, persona)?.personaId
        if (persona && (!personaId || contents.length !== 2 || !group.enabled)) return fail('请在原分组中编辑此人格和过滤器。')
        if (targets.size > 512) return fail('一个分组最多指定 512 个会话。')
        const patch = cfg.adapterChat?.[scopeKey(adapter)]
        if (personaId && patch?.personaId && patch.personaMode !== 'default') return fail('人格已固定，请在适配器绑定页确认优先级。')
        change = { type: 'scope', id: group.id, label: group.label, rule: rule([...targets.values()]), personaId }
        description = '「' + group.label + '」范围从 ' + list.length + ' 改为 ' + targets.size + ' 个会话，涉及 ' + count +
          ' 份配置' + (!group.enabled ? '，分组仍停用' : '')
        needsConfirmation = count > 1 || (count > 0 && Math.abs(targets.size - before) > 1)
      }
    }
  }
  const revision = tree.revision
  const key = JSON.stringify([identity, revision, configRevision(), change])
  const ticket = previews.get(env)
  if (confirm && action !== 'undo' && (!ticket || ticket.signature !== key || ticket.expires < Date.now() || ticket.value !== confirm))
    return fail('预览已过期、参数或设置已变化，未修改。请重新预览。')
  if (cfg.debug || preview || (needsConfirmation && !confirm)) {
    if (cfg.debug) return { ...noop('调试模式，仅预览。' + description), preview: true }
    const value = randomUUID()
    previews.set(env, { signature: key, value, expires: Date.now() + 90_000 })
    return { ...noop('尚未修改。' + description + '。确认后使用相同参数，移除 preview 并传 confirm=' + value), preview: true, confirm: value }
  }
  const current = env.root.config
  if (!permitted(current) || current.debug || bot.status !== 'online' || bot.selfId !== login.selfId ||
      !api.online(scope.platform, scope.botId, login.selfId))
    return fail('权限、运行模式或登录账号已变化，未保存。')
  previews.delete(env)
  try {
    const result = change.type === 'scope' || change.type === 'undo' ? await api.edit(change, revision) : await api.change(change, revision)
    const undo = change.type === 'scope' ? result.undo : change.type !== 'undo' && api.undo(result.revision, revision)
    if (undo) undos.set(env, { signature: identity, value: undo, expires: Date.now() + 90_000 })
    else undos.delete(env)
    return { ok: true, changed: true, scope_id: result.groupId || group?.id, undo: undo || undefined,
      message: '已保存。' + description + (result.groupId ? '。分组 ' + result.groupId : '') +
        (undo ? '。90 秒内可用 undo 撤销，confirm=' + undo : '') }
  } catch {
    return fail('分组修改未确认，请检查分组版本、人格 ID、会话重复分配或配置状态后再查询。')
  }
}
