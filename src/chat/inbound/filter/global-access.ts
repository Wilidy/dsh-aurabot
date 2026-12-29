import { isSandboxAccount, trustedPrivateUser } from '../../../core/config/owners.ts'

export interface InboundRule {
  platform: string
  botId?: string
  id: string
  enforced?: true
  channels?: '*' | string[]
}

export interface InboundAccess {
  allBots?: Array<{ platform: string; botId: string; only?: 'group' | 'private' }>
  platformLimits?: Array<{
    platform: string
    limitGroups: boolean
    limitPrivate: boolean
    blacklistEnabled?: boolean
  }>
  limitGroups: boolean
  limitPrivate: boolean
  groups: InboundRule[]
  privateUsers: InboundRule[]
  blacklistEnabled?: boolean
  blockedGroups?: InboundRule[]
  blockedUsers: InboundRule[]
}

export const defaultInboundAccess: InboundAccess = {
  allBots: [],
  limitGroups: true,
  limitPrivate: true,
  blacklistEnabled: false,
  blockedGroups: [],
  groups: [],
  privateUsers: [],
  blockedUsers: [],
}

type Actor = { platform: string; id: string }
type Incoming = { type: string; channelId: string; userId: string }

export function createInboundFilter(read: () => InboundAccess | undefined, allowLevelZero = () => false) {
  const membership = (bot: Actor, message: Incoming) =>
    effectiveMembership(read() ?? defaultInboundAccess, bot, message)
  const accepts = (bot: Actor, message: Incoming) => membership(bot, message) === 'whitelisted'
  const filter = (session: Incoming & { bot?: Actor; platform?: string; botId?: string; authority?: number }) => {
    if (!session || (session.authority === 0 && !allowLevelZero())) return false
    const bot = session.bot ?? { platform: session.platform || '', id: session.botId || '' }
    return !!bot.platform && !!bot.id && accepts(bot, session)
  }
  return Object.freeze(Object.assign(filter, { membership, accepts }))
}

export function identifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Boolean(value.trim()) &&
    value === value.trim() &&
    value.length <= 256 &&
    !/[\p{Cc}]/u.test(value)
  )
}

export function isChannelPrefixRule(value: unknown): value is string {
  return identifier(value) && value.indexOf('*') === value.length - 1
}

export function validInboundAccess(value: unknown): value is InboundAccess {
  if (!value || typeof value !== 'object') return false
  const gate = value as InboundAccess
  return (
    (gate.allBots === undefined ||
      (Array.isArray(gate.allBots) &&
        gate.allBots.every(
          (row) => row && identifier(row.platform) && row.platform !== '*' && identifier(row.botId) &&
            (row.only === undefined || row.only === 'private' || row.only === 'group'),
        ) &&
        new Set(gate.allBots.map((row) => JSON.stringify([row.platform, row.botId]))).size ===
          gate.allBots.length)) &&
    (gate.blacklistEnabled === undefined || typeof gate.blacklistEnabled === 'boolean') &&
    typeof gate.limitGroups === 'boolean' &&
    typeof gate.limitPrivate === 'boolean' &&
    (gate.platformLimits === undefined ||
      (Array.isArray(gate.platformLimits) &&
        gate.platformLimits.every(
          (row) =>
            row &&
            identifier(row.platform) &&
            row.platform !== '*' &&
            (row.blacklistEnabled === undefined || typeof row.blacklistEnabled === 'boolean') &&
            typeof row.limitGroups === 'boolean' &&
            typeof row.limitPrivate === 'boolean',
        ) &&
        new Set(gate.platformLimits.map((r) => r.platform)).size === gate.platformLimits.length)) &&
    [
      gate.groups,
      gate.privateUsers,
      gate.blockedUsers,
      gate.blockedGroups === undefined ? [] : gate.blockedGroups,
    ].every(
      (list) =>
        Array.isArray(list) &&
        list.every(
          (rule) =>
            rule &&
            identifier(rule.platform) &&
            identifier(rule.id) &&
            (rule.enforced === undefined ||
              (rule.enforced === true &&
                !!rule.botId &&
                (list === gate.blockedUsers || list === gate.blockedGroups))) &&
            (rule.channels === undefined ||
              (list === gate.blockedUsers &&
                (rule.channels === '*' ||
                  (Array.isArray(rule.channels) &&
                    rule.channels.length &&
                    rule.channels.every(identifier))))) &&
            (rule.botId === undefined || (rule.platform !== '*' && identifier(rule.botId))),
        ),
    )
  )
}

export function acceptsInbound(
  gate: InboundAccess | undefined,
  bot: Actor,
  message: Incoming,
): boolean {
  return effectiveMembership(gate ?? defaultInboundAccess, bot, message) === 'whitelisted'
}

// Keep listMembership free of directory lookups: it is also used to resolve a user's rank.
function effectiveMembership(gate: InboundAccess, bot: Actor, message: Incoming) {
  const status = listMembership(gate, bot, message)
  if (status === 'ordinary' && message.type === 'private' &&
      trustedPrivateUser(bot.platform, bot.id, message.userId)) return 'whitelisted'
  return status
}

export function listMembership(
  gate: InboundAccess | undefined,
  bot: Actor,
  message: Incoming,
  includeWholeBot = true,
): 'blacklisted' | 'whitelisted' | 'ordinary' {
  if (!gate) return 'ordinary'
  const local = gate.platformLimits?.find((r) => r.platform === bot.platform)
  const inScope = (rule: InboundRule) =>
    (rule.platform === '*' || rule.platform === bot.platform) &&
    (!rule.botId || rule.botId === bot.id) &&
    (rule.channels === undefined ||
      (message.type !== 'private' &&
        (rule.channels === '*' || rule.channels.includes(message.channelId))))
  const blocked = (list: InboundRule[], id: string) =>
    list.some(
      (rule) =>
        rule.id === id &&
        inScope(rule) &&
        (rule.enforced || gate.blacklistEnabled || local?.blacklistEnabled),
    )
  if (
    blocked(gate.blockedUsers, message.userId) ||
    (message.type !== 'private' && blocked(gate.blockedGroups ?? [], message.channelId))
  )
    return 'blacklisted'
  if (includeWholeBot && isSandboxAccount(bot.platform, bot.id)) return 'whitelisted'
  if (
    includeWholeBot &&
    gate.allBots?.some((row) => row.platform === bot.platform && row.botId === bot.id &&
      (!row.only || row.only === (message.type === 'private' ? 'private' : 'group')))
  )
    return 'whitelisted'
  const listedHere =
    message.type === 'private'
      ? gate.privateUsers.some((rule) => inScope(rule) && rule.id === message.userId)
      : gate.groups.some(
          (rule) =>
            inScope(rule) &&
            (rule.id === message.channelId ||
              ((message.type === 'group' || message.type === 'channel') &&
                !!message.channelId &&
                isChannelPrefixRule(rule.id) &&
                message.channelId.startsWith(rule.id.slice(0, -1)))),
        )
  return listedHere ? 'whitelisted' : 'ordinary'
}

type Owner = { platform: string; botId?: string; userId: string; role?: 4 | 5 }
export function allowNewOwnerChats(
  gate: InboundAccess,
  owners: Owner[],
  previous: Owner[] = [],
): InboundAccess {
  const key = (platform: string, botId: string | undefined, id: string) =>
    JSON.stringify([platform, botId || '', id])
  const keys = new Set([
    ...gate.privateUsers.map((row) => key(row.platform, row.botId, row.id)),
    ...previous
      .filter((row) => row.role !== 4)
      .map((row) => key(row.platform, row.botId, row.userId)),
  ])
  const privateUsers = [...gate.privateUsers]
  for (const { platform, botId, userId, role } of owners) {
    if (role === 4) continue
    const scope = key(platform, botId, userId)
    if (keys.has(scope)) continue
    privateUsers.push({ platform, ...(botId && { botId }), id: userId })
    keys.add(scope)
  }
  return { ...gate, privateUsers }
}
