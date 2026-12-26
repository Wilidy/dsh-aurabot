import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { issueLinkCode } from '../../../src/core/store/link-codes.ts'
import type { IdentityDirectory } from '../../../src/core/store/identity.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import type { Room } from '../../../src/core/bot/room.ts'
import type { openIdentityGroups } from './store.ts'

export function accountLinkTool(
  ctx: PluginContext,
  directory: IdentityDirectory,
  database: Awaited<ReturnType<typeof openIdentityGroups>>,
  room: Room,
  { session, actors },
) {
  if (room.kind !== 'private' || room.platform === 'sandbox' || isSandboxBot(room)) return
  const { platform, botId, id } = room
  const source = { platform, id }
  const bot = ctx.bots.get(botId, platform)
  const selfId = bot?.selfId
  const active = () => !ctx.signal.aborted && !!selfId && id !== selfId &&
    bot.status === 'online' && ctx.bots.get(botId, platform)?.selfId === selfId &&
    directory.authority({ platform, botId }, { type: 'private', userId: id, channelId: id }) > 0 &&
    !directory.isBot({ platform, botId }, id)
  const verified = () => {
    const ids = actors?.()
    return session?.platformTurn && session.userId === id && session.authority > 0 &&
      session.bot?.id === botId && session.bot.platform === platform && session.bot.selfId === selfId &&
      session.participantRanks?.length === 1 && ids?.length === 1 && ids[0] === id &&
      session.sourceMessage?.(session.messageId)?.userId === id && active()
  }
  if (!verified()) return
  return ctx.defineTool({
    name: 'resolve_linked_account',
    summary: '本人私聊生成跨平台关联验证码、查询已关联账号',
    description: '仅操作当前私聊用户本人。明确要求关联时用 generate_code，查询用 query。验证码由机器人私聊发送，不改变权限。',
    properties: {
      actions: { type: 'string', enum: ['generate_code', 'query'] },
      platform: { type: 'string', description: '另一个平台的标识，例如 qq、telegram' },
    },
    required: ['actions', 'platform'],
    async execute({ actions, platform: destination }) {
      const refused = { ok: false, message: '请由本人在私聊中指定另一个平台。' }
      if (!verified() || typeof destination !== 'string' || !/^[a-z][a-z0-9_-]{0,62}$/.test(destination) ||
        destination === platform || destination === 'sandbox') return refused
      if (actions === 'query') {
        const accounts = await database.linked(platform, id, destination)
        if (!verified()) return refused
        return { ok: true, accounts, message: accounts.map(a => a.platform + ' · ' + a.id).join('、') ||
          '尚未关联此平台的账号' }
      }
      if (actions !== 'generate_code') return refused
      if (!ctx.bots.list().some(b => b.platform === destination && b.status === 'online' && !isSandboxBot(b)))
        return { ok: false, message: '目标平台没有可用的在线机器人。' }
      try {
        await issueLinkCode(directory, {
          source, destination, active, link: target => database.linkVerified(source, target),
        }, text => bot.sendPrivateMessage(id, text))
        return { ok: true, message: '验证码已私聊发送，请在 5 分钟内用目标账号私聊机器人。' }
      } catch (error) {
        return { ok: false, message: error.message }
      }
    },
  })
}
