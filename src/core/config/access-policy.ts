import { canDelegate } from '../../chat/policy/rules/delegation.ts'
import { accessRules, validSubjectId, configurable, features, featureDecision, hasFullAccess, rankNames, ruleKey, type AccessRule } from './permissions.ts'
import { accountOwners } from './owners.ts'
import { type InboundAccess, acceptsInbound, listMembership } from '../../chat/inbound/filter/global-access.ts'
import { inRange } from '../bot/adapter-range.ts'

type Scope = { platform: string; botId: string }
type Subject = Scope & { channelId?: string; userId?: string }
export interface CommandPolicy extends Scope {
  channelId: string
  mode: 'only' | 'except'
  commands: string[]
  groups?: string[]
}
const id = validSubjectId
const subjectValid = (s: Subject) => id(s.platform) && id(s.botId) &&
  (s.channelId === undefined || id(s.channelId)) && (s.userId === undefined || id(s.userId)) &&
  !!(s.userId || s.channelId)
export function commandPolicies(raw: unknown): CommandPolicy[] {
  return Array.isArray(raw) ? raw.filter(r => r && subjectValid(r) && id(r.channelId) && !r.userId &&
    ['only', 'except'].includes(r.mode) && Array.isArray(r.commands) && r.commands.every(id) &&
    (r.groups === undefined || (Array.isArray(r.groups) && r.groups.every(id)))) : []
}
const same = (a: Subject, b: Subject) => a.platform === b.platform && a.botId === b.botId && a.channelId === b.channelId
export function commandAllowed(cfg, session, name: string, owner?: string, folders?: (key: string) => string[]) {
  if (hasFullAccess(session.authority) || session.type === 'private') return true
  const match = cfg.commandPolicies?.find(r => same(r, {
    platform: session.bot?.platform ?? session.platform, botId: session.bot?.id, channelId: session.channelId,
  }))
  if (!match) return true
  const selected = match.commands.includes(name) ||
    !!(owner && match.groups?.length && folders?.(owner).some(id => match.groups.includes(id)))
  return (match.mode === 'only') === selected
}

// Called from the console, the model and explicit chat commands. Always merge into the latest config.
export function changeAccess(cfg, subject: Subject, request: any, now = Date.now()) {
  const { action, minutes, keys } = request
  if (!subjectValid(subject)) throw Error('请指定平台、机器人和用户或频道 ID')
  if (action === 'commands') {
    if (subject.userId || !subject.channelId) throw Error('请选择频道')
    const policies = commandPolicies(cfg.commandPolicies).filter(r => !same(r, subject))
    if (request.mode !== 'inherit') {
      const [policy] = commandPolicies([{ ...subject, mode: request.mode, commands: keys, groups: request.groups }])
      if (!policy || (!policy.commands.length && !policy.groups?.length)) throw Error('请选择指令范围')
      policies.push({ ...policy, commands: [...new Set(policy.commands)] })
    }
    return { ...cfg, commandPolicies: policies }
  }
  if (!['allow','deny','inherit'].includes(action) || !Array.isArray(keys) || !keys.length ||
      !keys.every(k => configurable.includes(k))) throw Error('请选择有效的功能和操作')
  if (minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 525600))
    throw Error('有效期应为 1～525600 分钟，永久请填 0')
  const changes: AccessRule[] = keys.map(feature => ({
    ...subject, feature, effect: action, ...(minutes && { expiresAt: now + minutes * 60000 }),
  }))
  const affected = new Set(changes.map(ruleKey))
  const rules = accessRules(cfg.accessRules, now).filter(r => !affected.has(ruleKey(r)))
  return { ...cfg, accessRules: accessRules(action === 'inherit' ? rules : rules.concat(changes), now) }
}

export function effectiveFeature(cfg, rank: number, feature: AccessRule['feature'], target, userId: string) {
  const decision = featureDecision(cfg, rank, feature, target, userId)
  if (!decision.allowed || hasFullAccess(rank)) return decision
  if (feature === 'drawing' && cfg.imageGen?.ownerOnly)
    return { ...decision, allowed: false, source: '绘图插件仅允许管理员和主人' }
  const bot = {platform: target?.platform, id: target?.botId}
  if (feature === 'cover' && (cfg.ext?.song?.ownerOnly ?? cfg.song?.ownerOnly) &&
      !canDelegate(cfg, {type: target?.type, userId, bot, authority:rank}, 'sing'))
    return { ...decision, allowed: false, source: '翻唱插件仅允许管理者或已有委托' }
  return decision
}

export function diagnose(cfg, directory, subject: Subject, instance = subject.botId, kind = 'group') {
  if (!subjectValid(subject) || !subject.userId) throw Error('请填写用户 ID')
  const { platform, botId, userId, channelId } = subject
  const bot = { platform, id: botId }
  const type = channelId ? (kind === 'channel' ? 'channel' : 'group') : 'private'
  const msg = { type, channelId: channelId || userId, userId }
  const target = { platform, botId, type, id: msg.channelId }
  const rank = directory.level({ platform, botId, id: userId, kind: 'user' })
  const listed = listMembership(cfg.inboundAccess, bot, msg)
  const accepted = acceptsInbound(cfg.inboundAccess, bot, msg)
  const stages = [
    { label: '机器人总开关', allowed: !!cfg.enabled },
    { label: '适配器接入范围', allowed: inRange(cfg.adapterRanges?.[instance], type, msg.channelId) },
    { label: '绑定主人', allowed: platform === 'sandbox' || accountOwners(cfg, platform, botId).some(o => (o.role ?? 5) === 5) },
    { label: listed === 'blacklisted' ? '命中拦截名单' : accepted ? '名单放行' : '未通过会话准入', allowed: accepted },
  ]
  if (rank === 0) stages.push({ label: '受限用户准入', allowed: !!directory.isLevelZero?.({platform,botId},userId) &&
    (featureDecision(cfg,0,'chat').allowed || featureDecision(cfg,0,'commands').allowed) })
  const admitted = stages.every(s => s.allowed)
  const decisions = configurable.map(feature => ({
    feature, label: features[feature], ...effectiveFeature(cfg, rank, feature, target, userId),
  }))
  const policy = channelId && commandPolicies(cfg.commandPolicies).find(r => same(r, subject))
  return { rank, role: rankNames[rank], stages, admitted, decisions, policy: hasFullAccess(rank) ? undefined : policy,
    note: '功能权限仍受插件开关、分组过滤、指令自身等级和触发条件约束。' }
}

export function changeChatList(
  gate: InboundAccess,
  scope: { platform: string; botId: string },
  blacklist: boolean,
  kind: string,
  id: string,
  add: boolean,
) {
  const key = blacklist
    ? kind === 'group'
      ? 'blockedGroups'
      : 'blockedUsers'
    : kind === 'group'
      ? 'groups'
      : 'privateUsers'
  const rows = gate[key] ?? []
  const matches = (row) =>
    row.platform === scope.platform &&
    row.botId === scope.botId &&
    row.id === id &&
    row.channels === undefined
  if (
    add &&
    !blacklist &&
    rows.some(
      (row) =>
        row.id === id &&
        (row.platform === '*' || row.platform === scope.platform) &&
        (!row.botId || row.botId === scope.botId) &&
        row.channels === undefined,
    )
  )
    return gate
  const exists = rows.some(matches)
  if (add && rows.some((row) => matches(row) && (!blacklist || row.enforced))) return gate
  if (!add && !exists) return gate
  const next = rows.filter((row) => !matches(row))
  if (add) next.push({ ...scope, id, ...(blacklist && { enforced: true as const }) })
  return { ...gate, [key]: next }
}
