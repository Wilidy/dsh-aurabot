import { changeChatList, changeAccess, diagnose } from '../../../src/core/config/access-policy.ts'
import { configurable, hasFullAccess } from '../../../src/core/config/permissions.ts'
import {
  acceptsInbound,
  isChannelPrefixRule, identifier,
  listMembership,
} from '../../../src/chat/inbound/filter/global-access.ts'
import { defineTool, str } from '../../../src/tools/index.ts'

export { changeChatList } from '../../../src/core/config/access-policy.ts'

export function chatListTools(ctx, { chat, target, session, actors, bot }) {
  if (
    !['group', 'private', 'channel'].includes(target.type) ||
    !['group', 'private', 'channel'].includes(chat.kind)
  )
    return []
  if (!hasFullAccess(session?.authority)) return []
  if (session.platformTurn === false || new Set(actors?.() ?? []).size !== 1) return []
  const scope = { platform: target.platform, botId: target.botId }
  const self = bot.selfId
  const inGroup = target.type !== 'private'
  function authorizedSource(cfg) {
    const senders = new Set<string>(typeof actors === 'function' ? actors() : [])
    if (
      !hasFullAccess(session?.authority) ||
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
      hasFullAccess(ctx.require('identity-directory').authority(scope, source))
    )
      return source
  }

  const rules = defineTool({
    name: 'access_rules',
    summary: '权限诊断、单项授权、禁止与恢复继承',
    description: '仅按管理员本人明确要求操作当前机器人。指定用户适用于其所有会话，同时指定频道则仅限该频道。仅指定频道适用于所有普通成员。diagnose 必须提供用户。不得用等级变更替代单项授权。',
    properties: {
      action: { type: 'string', enum: ['diagnose', 'allow', 'deny', 'inherit', 'commands'] },
      user_id: str('用户原始 ID'),
      channel_id: str('频道原始 ID，当前群用 here'),
      keys: { type: 'array', items: { type: 'string', enum: [...configurable] }, description: '绘画 drawing、视频 video、翻唱 cover，可批量' },
      mode: { type: 'string', enum: ['only','except','inherit'], description:'commands 操作使用，仅允许、排除或恢复频道指令范围' },
      commands: { type:'array', items:{type:'string'}, description:'指令主名称列表，按明确要求整批替换当前频道指令范围' },
      minutes: { type: 'integer', minimum: 0, maximum: 525600, description: '有效分钟，0 或省略为永久' },
    },
    required: ['action'],
    execute: async ({ action, user_id, channel_id, keys, minutes, commands, mode }) => {
      const source = authorizedSource(ctx.root.config)
      if (!source || source.userId !== session.userId || session.participantRanks?.length > 1 ||
          (session.sourceMessage && (session.sourceMessage(session.messageId)?.userId !== source.userId ||
            !hasFullAccess(session.sourceMessage(session.messageId)?.authority))))
        return { ok: false, message: '需要管理员或主人本人在本轮明确请求。' }
      if (channel_id === 'here' && !inGroup) return { ok: false, message: '请提供频道 ID' }
      if (typeof action !== 'string' || (user_id !== undefined && typeof user_id !== 'string') ||
          (channel_id !== undefined && typeof channel_id !== 'string')) return { ok: false, message: '请使用字符串 ID' }
      const subject = { ...scope, userId: user_id as string, channelId: channel_id === 'here' ? target.id : channel_id as string }
      const directory = ctx.require('identity-directory')
      try {
        if (action === 'diagnose') return { ok: true, ...diagnose(ctx.root.config, directory, subject, bot.instanceId || bot.id) }
        if (action === 'commands') {
          if (subject.userId || !subject.channelId || minutes !== undefined) throw Error('指令范围仅适用于频道，不支持临时授权')
          const current = ctx.root.config.commandPolicies?.find(p => p.platform === scope.platform &&
            p.botId === scope.botId && p.channelId === subject.channelId)
          if (current?.groups?.length) throw Error('此频道已跟随分组，请在控制台编辑，以免覆盖动态规则。')
          ctx.root.update(cur => changeAccess(cur, subject, {action, keys:commands, mode}))
          return {ok:true, message:'已更新频道的指令范围。'}
        }
        if (!['allow','deny','inherit'].includes(action)) throw Error('操作无效')
        if (user_id && action !== 'inherit' && hasFullAccess(directory.level({ ...scope, kind: 'user', id: user_id })))
          throw Error('4 级及以上始终拥有完整权限')
        ctx.root.update(cur => changeAccess(cur, subject, { action, keys, minutes }))
        const report = subject.userId ? diagnose(ctx.root.config, directory, subject, bot.instanceId || bot.id) : undefined
        return { ok: true, message: '已更新单项权限，未改变等级与准入名单。', action, keys, minutes: minutes || 0,
          admitted: report?.admitted, decisions: report?.decisions.filter(d => Array.isArray(keys) && keys.includes(d.feature)) }
      } catch (error) { return { ok: false, message: error.message } }
    },
  })
  return [rules, ...[false, true].map((blacklist) => {
    const label = blacklist ? '黑名单' : '白名单'
    return defineTool({
      name: blacklist ? 'chat_blacklist' : 'chat_whitelist',
      description:
        '仅按 管理员或主人本轮明确要求增删当前机器人' +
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
        const denied = { ok: false, message: '仅接受已放行会话中 管理员或主人本人的请求。' }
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
        if (!((identifier(id) && !id.includes('*')) || (allowPrefix && isChannelPrefixRule(id))))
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
  })]
}
