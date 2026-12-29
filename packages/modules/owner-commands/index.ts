import { changeAccess, changeChatList, diagnose } from '../../../src/core/config/access-policy.ts'
import { roomKey } from '../../../src/core/bot/room.ts'
import { hasFullAccess, permits, configurable, features } from '../../../src/core/config/permissions.ts'
import { Schema } from '../../../src/core/config/shape/schema.ts'
import { createMutes } from '../../../src/chat/policy/mutes.ts'
import { defaultInboundAccess } from '../../../src/chat/inbound/filter/global-access.ts'
import type { SessionLike } from '../../../src/types/core/session.ts'
import { BUILTIN, runBuiltin, type ChatRef } from './actions.ts'

export const name = '主人命令'
export const usage =
  '4 级管理员和主人可在任意群或频道使用本插件已启用的指令。无需知道群号，直接 @机器人 发送「将此群添加至白名单」即可。查询指令默认仅开启 inspect，其他指令可按需开启。'
export const description =
  '4 级管理员和主人可在白名单外使用本插件的指令。管理员可在已放行的会话中调整接话频率、思考档位、会话和记忆。'
export const reloadOnConfig = true
export const Config = Schema.object(
  Object.fromEntries(
    BUILTIN.map((item) => [
      item.name,
      Schema.boolean()
        .default(item.name === 'inspect')
        .description(item.name + ' · ' + item.description),
    ]),
  ),
)

function chatOf(session: SessionLike): ChatRef {
  const kind = session.isPrivate ? 'private' : 'group'
  return {
    kind,
    chatId: roomKey(session.target),
    groupId: session.isPrivate ? '' : session.channelId,
    userId: session.userId,
    platform: session.platform,
    botId: session.bot.id,
    nickname: session.userName,
    messageId: session.messageId,
    channelId: session.channelId,
    guildId: session.guildId,
    selfId: session.bot.selfId,
  }
}

const controls = [
  [
    'set_chat_activity',
    '根据管理员当前要求调整此聊天的发言。silent 暂停，active 恢复，quiet 仅被叫时回复，chatty 增加插话，normal 恢复默认群策略。',
    {
      mode: { type: 'string', enum: ['silent', 'active', 'quiet', 'chatty', 'normal'] },
      minutes: { type: 'integer', minimum: 0, maximum: 10080 },
    },
    ['mode'],
    (args) => [args.mode, String(args.minutes || 0)],
  ],
  [
    'set_chat_effort',
    '查询或切换当前聊天的模型思考档位。',
    { effort: { type: 'string' } },
    [],
    (args) => ['effort', args.effort || ''],
  ],
  [
    'manage_proactive_contacts',
    '管理主动私聊名单，新增账号必须已在私聊白名单内。',
    { action: { type: 'string', enum: ['list', 'add', 'del'] }, user_id: { type: 'string' } },
    ['action'],
    (args) => ['speak', args.action === 'list' ? '' : args.action + ' ' + (args.user_id || '')],
  ],
  [
    'reset_current_chat',
    '仅在管理员明确要求重新开始当前聊天时归档当前会话。',
    {},
    [],
    () => ['reset', ''],
  ],
  [
    'remember_for_owner',
    '按管理员明确要求保存关于本人的记忆。',
    { text: { type: 'string' } },
    ['text'],
    (args) => ['remember', args.text],
  ],
] as const

const GROUP_LIST_COMMANDS = [
  {
    name: '将此群添加至白名单',
    description: '管理员和主人可将当前群聊或频道加入此机器人的白名单',
    blacklist: false,
    add: true,
  },
  {
    name: '将此群移出白名单',
    description: '管理员和主人可将当前群聊或频道移出此机器人的白名单',
    blacklist: false,
    add: false,
  },
  {
    name: '将此群添加至黑名单',
    description: '管理员和主人可将当前群聊或频道加入此机器人的黑名单',
    blacklist: true,
    add: true,
  },
  {
    name: '将此群移出黑名单',
    description: '管理员和主人可将当前群聊或频道移出此机器人的黑名单',
    blacklist: true,
    add: false,
  },
] as const

export function apply(ctx) {
  const mutes = createMutes()
  ctx.provide('mutes', mutes)
  for (const item of GROUP_LIST_COMMANDS) {
    const command = ctx
      .command(item.name, item.description, {
        authority: 4,
        silentUnpermitted: true,
      })
    if (item.add && !item.blacklist)
      command.alias?.('把这个群加到白名单','我想要把这个群加到白名单里面','将此频道添加至白名单')
    command.action(async ({ session }) => {
        if (!hasFullAccess(session.authority)) return
        if (session.isPrivate) {
          await session.send('此指令仅可在群聊中使用。')
          return
        }
        const scope = { platform: session.platform, botId: session.bot.id }
        const groupId = session.channelId
        const currentGate = ctx.root.config.inboundAccess ?? defaultInboundAccess
        let nextGate = changeChatList(
          currentGate,
          scope,
          item.blacklist,
          'group',
          groupId,
          item.add,
        )
        if (!item.blacklist && item.add) {
          nextGate = changeChatList(nextGate, scope, true, 'group', groupId, false)
        }
        if (nextGate === currentGate) {
          const unchanged = item.add
            ? item.blacklist
              ? '此群已在黑名单中。'
              : '此群已在白名单中。'
            : item.blacklist
              ? '此群不在黑名单中。'
              : '此群不在白名单中。'
          await session.send(unchanged)
          return
        }
        ctx.root.update((cur) => {
          const gate = cur.inboundAccess ?? defaultInboundAccess
          let updated = changeChatList(gate, scope, item.blacklist, 'group', groupId, item.add)
          if (!item.blacklist && item.add) {
            updated = changeChatList(updated, scope, true, 'group', groupId, false)
          }
          return { ...cur, inboundAccess: updated }
        })
        const done = item.add
          ? item.blacklist
            ? '已将此群添加至黑名单。'
            : '已将此群添加至白名单。'
          : item.blacklist
            ? '已将此群移出黑名单。'
            : '已将此群移出白名单。'
        await session.send(done)
      })
  }
  ctx.command('权限 <操作:text>', '查询、允许、禁止或继承单项权限，可指定有效分钟数', { authority: 4 })
    .action(async ({ session, rawArgs }) => {
      if (!hasFullAccess(session.authority)) return
      const [verb, who, feature, duration, extra] = String(rawArgs || '').trim().split(/\s+/)
      const scope = { platform: session.platform, botId: session.bot.id }
      const subject = { ...scope, userId: who === '本群' ? undefined : who,
        channelId: !session.isPrivate && (who === '本群' || verb === '查询') ? session.channelId : undefined }
      const directory = ctx.require('identity-directory')
      if (verb === '查询' && subject.userId) {
        const d = diagnose(ctx.root.config, directory, subject, session.bot.instanceId || scope.botId)
        return session.send([d.rank + ' 级 · ' + d.role, d.stages.find(s => !s.allowed)?.label || '已准入',
          ...d.decisions.map(r => r.label + (r.allowed ? ' 允许' : ' 禁止') + ' · ' + r.source)].join('\n'))
      }
      const key = configurable.find(k => k === feature || features[k] === feature)
      const action = new Map([['允许','allow'], ['禁止','deny'], ['继承','inherit']]).get(verb)
      if (!key || !action || !who || extra || (duration && !/^\d+$/.test(duration)))
        return session.send('权限 查询 用户ID，或 权限 允许 用户ID或本群 绘图 [分钟]。允许可换成禁止或继承，绘图可换成视频生成、翻唱等。用户规则适用本机器人全部会话。')
      try {
        if (subject.userId && action !== 'inherit' && hasFullAccess(directory.level({ ...scope, kind: 'user', id: who })))
          return session.send('4 级及以上拥有完整权限。')
        ctx.root.update(cur => changeAccess(cur, subject, { action, keys: [key], minutes: Number(duration || 0) }))
        return session.send('已更新' + features[key] + '权限。' + (duration && +duration && action !== 'inherit' ? duration + ' 分钟后恢复继承。' : ''))
      } catch (error) { return session.send(error.message) }
    })
  const environment = (bot, permitted, commandsFor = () => []) => ({
    getConfig: () => ctx.root.config,
    setConfig: (next) => ctx.root.update(() => next),
    chat: ctx.chat,
    mutes,
    bot: () => bot,
    mood: ctx.get('mood'),
    memory: ctx.get('memory'),
    commands: commandsFor,
    ownerStillCurrent: permitted,
    reasoningFor: async (provider, model) =>
      (await ctx.llm.config.model.list()).find(
        (row) => row.provider === provider && row.model === model,
      )?.reasoning,
    log: ctx.logger,
  })
  for (const item of BUILTIN) {
    if (ctx.config[item.name] !== true) continue
    ctx
      .command(item.name)
      .description(item.description)
      .authority(4)
      .action(async ({ session }) => {
        if (!hasFullAccess(session.authority)) return
        const reply = await runBuiltin(
          item.name,
          '',
          chatOf(session),
          environment(
            session.bot,
            () => hasFullAccess(session.authority),
            () => ctx.commands(session),
          ),
        )
        if (reply) await session.send(reply)
      })
  }
  ctx.tool(({ target, sessionId, session }) => {
    const directory = ctx.services?.get('identity-directory')
    const permitted = () => hasFullAccess(session?.authority) && ctx.turnFromOwner(sessionId)
    if (!target || !directory || !permitted()) return []
    const scope = { platform: target.platform, botId: target.botId }
    return [ctx.defineTool({
      name: 'set_user_bot',
      summary: '查询、标记或取消机器人身份',
      description: '主人明确指出哪些用户是机器人时，按真实 userId 批量标记；误标时可恢复为真人。无法确定 ID 先询问。list 查询当前实例，标记只降低群聊接话概率，不封禁。',
      properties: {
        action: { type: 'string', enum: ['mark', 'unmark', 'list'] },
        ids: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['action'],
      async execute({ action, ids }) {
        if (!permitted()) return { ok: false, message: '需要主人确认' }
        if (action === 'list') return { ok: true, users: directory.botUsers(scope) }
        if ((action !== 'mark' && action !== 'unmark') || !Array.isArray(ids) || ids.some(id => typeof id !== 'string'))
          return { ok: false, message: '请核对操作和用户 ID' }
        try {
          const changed = await directory.markBots(scope, ids, action === 'mark')
          return { ok: true, ids: changed, is_bot: action === 'mark' }
        } catch (error) {
          return { ok: false, message: error.message }
        }
      },
    })]
  }, ['set_user_bot'])
  ctx.toolSummary?.('当主人指出机器人账号时调用 set_user_bot 标记、取消或查询。按管理者要求切换聊天活跃度或思考档位、管理主动联系名单、重置会话或记忆。')
  ctx.tool(
    ({ session, sessionId, actors, target, chat }) => {
      const permitted = () => permits(ctx.root.config, session?.authority, 'management') &&
        (hasFullAccess(session.authority) ? ctx.turnFromOwner(sessionId) : actors?.().length === 1)
      if (!target || !permitted()) return []
      const bot = ctx.bots.get(target.botId, target.platform)
      if (!bot) return []
      const ref: ChatRef = {
        ...chat,
        userId: chat.userId || actors?.()[0],
        platform: target.platform,
        botId: target.botId,
        groupId: target.type === 'group' ? target.id : '',
      }
      return controls.map(([name, description, properties, required, action]) =>
        ctx.defineTool({
          name,
          description,
          properties,
          required,
          execute: async (args) => {
            if (!permitted()) return { ok: false, message: '当前发言人需要管理员权限。' }
            if (
              name === 'set_chat_activity' &&
              !['silent', 'active', 'quiet', 'chatty', 'normal'].includes(args.mode)
            )
              return { ok: false, message: '未知的发言模式。' }
            const senders = actors?.() ?? [session.userId]
            if (name === 'remember_for_owner' && (senders.length !== 1 || !senders[0]))
              return { ok: false, message: '无法确定这条记忆属于哪一个账号。' }
            const [op, arg] = action(args)
            return {
              message: await runBuiltin(
                op,
                arg,
                { ...ref, userId: senders[0] },
                environment(bot, permitted),
              ),
            }
          },
        }),
      )
    },
    controls.map(([name]) => name),
  )
}
