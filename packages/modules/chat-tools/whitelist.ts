import {
  acceptsInbound,
  isChannelPrefixRule,
  listMembership,
  type InboundAccess,
} from '../../../src/chat/inbound/filter/global-access.ts'
import { isChannelId } from '../../../src/core/bot/id.ts'
import { defineTool, str } from '../../../src/tools/index.ts'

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

export function chatListTools(ctx, { chat, target, session, actors, bot }) {
  if (
    !['group', 'private', 'channel'].includes(target.type) ||
    !['group', 'private', 'channel'].includes(chat.kind)
  )
    return []
  if (session?.authority !== 5) return []
  if (session.platformTurn === false || new Set(actors?.() ?? []).size !== 1) return []
  const scope = { platform: target.platform, botId: target.botId }
  const self = bot.selfId
  const inGroup = target.type !== 'private'
  function authorizedSource(cfg) {
    const senders = new Set<string>(typeof actors === 'function' ? actors() : [])
    if (
      session?.authority !== 5 ||
      session.platformTurn === false ||
      senders.size !== 1 ||
      !self
    )
      return undefined
    const [userId] = senders
    const source = { type: target.type, channelId: target.id, userId }
    const current = ctx.bots.get(scope.botId, scope.platform)
    if (
      current?.selfId === self &&
      current.status === 'online' &&
      (inGroup || target.id === userId) &&
      acceptsInbound(cfg.inboundAccess, bot, source) &&
      ctx.require('identity-directory').authority(scope, source) === 5
    )
      return source
  }

  return [false, true].map((blacklist) => {
    const label = blacklist ? '黑名单' : '白名单'
    return defineTool({
      name: blacklist ? 'chat_blacklist' : 'chat_whitelist',
      description:
        '仅按 5 级主人本轮明确要求增删当前机器人' +
        label +
        '（群内回执勿透露其他群号）。' +
        (blacklist ? '封禁用户覆盖私聊与群聊。' : '放行后仍按触发规则接话；仅问原因时不改名单。'),
      properties: {
        action: { ...str('添加或移除'), enum: ['add', 'remove'] },
        kind: { ...str('用户或群'), enum: ['private', 'group'] },
        id: str('用户/群/频道 ID；当前群可填 here' + (blacklist ? '' : '（群支持前缀或 *）')),
        member_name: str('仅当前群按群名片/昵称指定，与 id 二选一'),
      },
      required: ['action', 'kind'],
      execute: async ({ action, kind, id, member_name }) => {
        const denied = { ok: false, message: '仅接受已放行会话中 5 级主人本人的请求。' }
        const source = authorizedSource(ctx.root.config)
        if (!source) return denied
        if (
          (action !== 'add' && action !== 'remove') ||
          (kind !== 'private' && kind !== 'group') ||
          Boolean(id) === Boolean(member_name)
        )
          return { ok: false, message: '请明确操作、名单类型，并指定一个账号或群。' }
        if (member_name) {
          if (!inGroup || kind !== 'private' || typeof member_name !== 'string')
            return { ok: false, message: '请指定目标 ID。' }
          let members
          try {
            members = await bot.getUserList(chat.guildId || target.id)
          } catch {
            return { ok: false, message: '无法读取当前群成员，请主人 @ 对方或提供账号 ID。' }
          }
          const found = new Set<string>(
            members
              .filter((m) => [m.nick, m.user.nick, m.user.name].includes(member_name.trim()))
              .map((m) => m.user.id),
          )
          if (found.size !== 1)
            return { ok: false, message: '无法唯一确定这位成员，请主人 @ 对方或提供账号 ID。' }
          id = [...found][0]
        }
        if (kind === 'group' && id === 'here' && inGroup) id = target.id
        const allowPrefix = !blacklist && kind === 'group'
        if (!(isChannelId(id) || (allowPrefix && isChannelPrefixRule(id))))
          return { ok: false, message: '请提供有效的目标 ID。' }
        if (authorizedSource(ctx.root.config)?.userId !== source.userId) return denied
        const add = action === 'add'
        const directory = ctx.require('identity-directory')
        const removesAccess = blacklist ? add : !add
        if (
          kind === 'private' &&
          (id === self || (removesAccess && directory.level({ ...scope, id, kind: 'user' }) === 5))
        )
          return { ok: false, message: '此操作不能用于机器人自己或移除主人的访问权限。' }
        const gate = ctx.root.config.inboundAccess
        const next = changeChatList(gate, scope, blacklist, kind, id, add)
        if (next !== gate)
          ctx.root.update((cur) => ({
            ...cur,
            inboundAccess: changeChatList(cur.inboundAccess, scope, blacklist, kind, id, add),
          }))
        const unblocked =
          blacklist &&
          !add &&
          kind === 'private' &&
          (await directory.unblockUser(scope, source, id))
        const subject = { type: kind, channelId: id, userId: kind === 'private' ? id : '' }
        const membership = listMembership(ctx.root.config.inboundAccess, bot, subject)
        let message =
          next === gate && !unblocked
            ? '名单无需变更。'
            : (add ? '已加入' : '已移出') + label + '。'
        if (add && !blacklist && next === gate)
          message = kind === 'group' ? '这个群已经在白名单里了。' : '这个账号已经在私聊白名单里了。'
        if (membership === 'blacklisted' && !(blacklist && add))
          message += '目标仍受已有黑名单规则限制。'
        if (membership === 'whitelisted' && !blacklist && !add) message += '其他放行规则仍然有效。'
        if (
          kind === 'private' &&
          membership !== 'blacklisted' &&
          directory.level({ ...scope, kind: 'user', id }) === 0
        )
          message += '此用户另有 0 级权限限制。'
        return { ok: true, message }
      },
    })
  })
}
