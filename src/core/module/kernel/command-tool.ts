import { randomUUID } from 'node:crypto'
import { permits, toolFeature } from '../../config/permissions.ts'
import { roomKey } from '../../bot/room.ts'
import { withSessionOwner } from '../../llm/session-turn.ts'
import { resolveTurnTool } from '../../llm/tool-turn.ts'
import { matchesPluginFilter, supportsPluginFilter } from '../filter.ts'
import type { SessionLike } from '../../../types/core/session.ts'
import type { createContributions } from './contributions.ts'

const permissions = new Map<string, number>([
  ['workspace_attachment', 1],
  ['workspace_environment', 1],
  ['read_forward', 4],
  ['mention_history', 1],
  ['qq_react_message', 1],
  ['device_control', 5],
  ['qq_group_admin', 4],
  ['qq_request_friend', 5],
  ['qq_request_group', 5],
  ['qq_list_friend_requests', 5],
  ['qq_list_group_requests', 5],
  ['qq_handle_friend_request', 5],
  ['qq_handle_group_request', 5],
  ['balance_now', 4],
])

export async function runCommandTool(
  session: SessionLike,
  name: string,
  args: Record<string, unknown>,
  getConfig: () => any,
  buildTools: ReturnType<typeof createContributions>['buildTools'],
  directory: { read(target: unknown, message: unknown): number } | null,
) {
  const minimum = permissions.get(name)
  const cfg = getConfig()
  const { bot, target, userId, type, channelId, messageId } = session
  const selfId = bot?.selfId
  const rank = () =>
    Math.min(session.authority, directory?.read(target, { type, channelId, userId }) ?? 0)
  if (
    !minimum ||
    !(session.authority >= minimum) ||
    !selfId ||
    !userId ||
    !messageId ||
    !cfg.enabled ||
    cfg.debug ||
    bot.status !== 'online' ||
    !target ||
    target.platform !== bot.platform ||
    target.botId !== bot.id ||
    target.type !== type ||
    target.id !== (type === 'private' ? userId : channelId)
  )
    return { ok: false, message: '请在已启用且关闭调试的机器人上，使用有权限的真实会话。' }
  if (!(rank() >= minimum) || !permits(cfg, rank(), toolFeature(name)))
    return { ok: false, message: '当前权限不足。' }
  if (
    (name === 'device_control' || name === 'balance_now' || name.includes('request')) &&
    type !== 'private'
  )
    return { ok: false, message: '请在私聊中操作。' }
  if (
    name === 'qq_group_admin' &&
    (type !== 'group' || (args.group_id && args.group_id !== target.id))
  )
    return { ok: false, message: '仅限当前群。' }
  const sessionId =
    name === 'device_control'
      ? 'device-command:' + JSON.stringify([roomKey(target), selfId])
      : 'command:' + randomUUID()
  const actor = {
    userId,
    messageId,
    platform: target.platform,
    platformTurn: true,
    get authority() {
      return bot.selfId === selfId && bot.status === 'online' ? rank() : 0
    },
  }
  const owner = () => actor.authority >= 5
  return withSessionOwner(sessionId, owner, async () => {
    const tools = buildTools(
      {
        sessionId,
        target,
        selfId,
        viaCommand: true,
        session: actor,
        actors: () => [userId],
        level: owner() && type === 'private' ? 'full' : 'social',
        chat: {
          kind: type,
          chatId: roomKey(target),
          userId,
          channelId,
          ...(type === 'group' ? { groupId: channelId } : {}),
        },
      },
      false,
      (rec) =>
        !supportsPluginFilter(rec.source === 'builtin', rec.def.filter) ||
        matchesPluginFilter(cfg.pluginFilters?.[rec.moduleId], session),
    )
    const tool = resolveTurnTool<any>(tools, name)
    if (!tool)
      return {
        ok: false,
        unavailable: true,
        message: '工具不可用，请检查插件开关、过滤器、权限和平台能力。',
      }
    return tool.execute(args, {})
  })
}
