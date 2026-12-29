import { fullHost } from '../../../core/config/permissions.ts'
import { acceptsInbound } from '../../inbound/filter/global-access.ts'
import { scopeOfRoom } from '../../../core/bot/room.ts'
import { hasOwnerAccess, ownerId } from '../../../core/config/owners.ts'

const scopeOf = (where) => {
  if (where?.platform && where?.botId)
    return { platform: String(where.platform), botId: String(where.botId) }
  return where?.chatId ? scopeOfRoom(where.chatId) : null
}
export const LEVELS = ['full', 'social', 'chat']

export function checkAllowed(cfg, msg) {
  const scope = scopeOf(msg) ?? { platform: msg.platform || '', botId: msg.botId || '' }
  const allowed = acceptsInbound(
    cfg.inboundAccess,
    { platform: scope.platform, id: scope.botId },
    {
      type: msg.kind,
      channelId: String(msg.groupId || msg.channelId || ''),
      userId: String(msg.userId || ''),
    },
  )
  return { allowed, reason: allowed ? '允许响应' : '会话限制' }
}

export function groupResponseMode(cfg, groupId, where?) {
  const id = String(groupId)
  if (!checkAllowed(cfg, { ...where, kind: 'group', groupId: id }).allowed) return 'off'
  return 'chat'
}
export const GROUP_RESPONSE_LABELS = {
  off: '不响应群消息',
  chat: '允许 AI 聊天',
}

export const GROUP_OWNER_TOOLS = ['off', 'owner', 'members']

export function groupOwnerTools(cfg, chat) {
  if (!chat || chat.kind !== 'group') return 'off'
  const mode = cfg?.group?.ownerTools
  if (mode !== 'owner' && mode !== 'members') return 'off'
  return mode
}

export function levelFor(cfg, chat) {
  if (chat.kind === 'private' && isOwner(cfg, chat.userId, chat)) {
    if (!fullHost(cfg) && cfg.ownerLevel !== 'chat') return 'social'
    return LEVELS.includes(cfg.ownerLevel) ? cfg.ownerLevel : 'full'
  }

  if (chat.kind === 'group' && groupOwnerTools(cfg, chat) !== 'off' && fullHost(cfg)) return 'group-full'
  return 'social'
}

export function presetFor(level, _cfg, _chat?) {
  if (level === 'group-full') return 'aurabot-group-owner'
  if (level !== 'full') return 'aurabot-social'
  return 'aurabot-private-long'
}

export function isOwner(cfg, userId, where?) {
  if (String(userId || '') === '') return false
  const scope = scopeOf(where)
  if (!scope) return String(userId) === String(ownerId(cfg) || '')
  return hasOwnerAccess(cfg, String(userId), scope.platform, scope.botId)
}
