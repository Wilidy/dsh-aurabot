import { hasFullAccess } from '../../../../src/core/config/permissions.ts'
import type { ToolDefinition } from '../../../../src/tools/index.ts'
import { resolveTurnTool } from '../../../../src/core/llm/tool-turn.ts'
import { randomUUID } from 'node:crypto'
import { withSessionOwner } from '../../../../src/core/llm/session-turn.ts'
import { ownerId, ownerRoom } from '../../../../src/core/config/owners.ts'
import { roomKey, roomOf, targetOfRoom } from '../../../../src/core/bot/room.ts'
import { toolInputError } from '../../../../src/tools/input-check.ts'

export function registerSimulationRoutes({ mods, getConfig, hub, pipeline, bots, http }) {
  const { route, query, readBody } = http

  const simScope = () => roomOf(ownerRoom(getConfig())) ?? { platform: 'sandbox', botId: 'sim' }
  const simChat = (b, bot = null) => {
    const scope = bot ? { platform: bot.platform, botId: bot.id } : simScope()
    const configured = bot
      ? getConfig().owners?.find(
          (o) => o.platform === bot.platform && (!o.botId || o.botId === bot.id),
        )?.userId
      : ownerId(getConfig())
    const owner = b.as !== 'other' && !!configured
    const userId = owner ? configured : '10001'
    const group = b.kind === 'group'
    const groupId = String(b.groupId || getConfig().allow.groups[0] || '10002')
    return {
      owner,
      userId,
      chat: group
        ? {
            chatId: roomKey({ ...scope, type: 'group', id: groupId }),
            kind: 'group',
            groupId,
            userId,
          }
        : {
            chatId: roomKey({ ...scope, type: 'private', id: userId }),
            kind: 'private',
            userId,
          },
    }
  }

  const sentLines = (sent) =>
    sent.map((s) => ({
      chatId: s.chatId,
      note: s.note,
      text: s.message.some((part) => part.type === 'text')
        ? s.message
            .map((part) =>
              part.type === 'text'
                ? part.attrs.content
                : part.type === 'quote'
                  ? ''
                  : `[${part.type}]`,
            )
            .join('')
        : s.note,
    }))
  route('/modules/simulate', async (req) => {
    const b = await readBody(req)
    const { owner, userId, chat } = simChat(b)
    const text = String(b.text || '')
    const steps = []
    const msg = {
      ...chat,
      nickname: owner ? getConfig().ownerName || '主人' : '路人',
      role: '',
      messageId: 'sim',
      text,
      mentioned: Boolean(b.mentioned),
      replyId: '',
      images: [],
      stickers: [],
      records: [],
      forwards: [],
      raw: { simulated: true },
    }
    const { sent } = await hub.capture(
      async () => {
        if (text) {
          const cmd = pipeline.resolve(text)
          if (cmd) {
            steps.push(
              `这是指令 /${cmd.name}${cmd.module ? '（模块「' + cmd.module + '」）' : ''}，需要 ${cmd.authority} 级；模拟里不执行，请在沙盒里试`,
            )
          } else if (await mods.claim('chat/message', msg)) {
            steps.push('有模块接管了这条消息，她不会再回')
          } else {
            steps.push('没有模块接管，这条会交给她（模拟里不会真的让她想）')
          }
        }
        if (b.reply) {
          const items = await hub.deliver(chat.chatId, String(b.reply), {
            simulate: true,
          })
          steps.push(
            items ? `她的回复经过模块改写后拆成 ${items.length} 条` : '她的回复被模块拦下了，不发',
          )
        }
      },
      { simulate: true },
    )
    return { ok: true, steps, sent: sentLines(sent) }
  })
  async function simulatedTools(input) {
    const bot = input.botId && bots?.get(input.botId, input.platform)
    if (
      input.botId &&
      (!input.platform ||
        bot?.status !== 'online' ||
        bot.platform !== input.platform ||
        (input.selfId && bot.selfId !== input.selfId))
    )
      return null
    const { owner, userId, chat } = simChat(input, bot)
    const target = targetOfRoom(chat.chatId)
    const selfId = bot?.selfId || (target && bots?.get(target.botId, target.platform)?.selfId)
    const sessionId = 'sim-' + randomUUID()
    const session = {
      userId,
      platform: target?.platform,
      type: target?.type,
      channelId: target?.id,
      selfId,
      get authority() {
        if (!target) return 0
        const rank =
          mods.services
            .get('session-authority')
            ?.read(
              { platform: target.platform, botId: target.botId },
              { type: target.type, channelId: target.id, userId },
            ) ?? 0
        return owner ? rank : Math.min(rank, 1)
      },
    }
    const fromOwner = () => hasFullAccess(session.authority)
    const level = fromOwner() && chat.kind === 'private' ? 'full' : 'social'
    const tools = await withSessionOwner(sessionId, fromOwner, async () =>
      mods.buildTools(
        {
          chat,
          target,
          level,
          sessionId,
          session,
          actors: () => [userId],
          selfId,
          images: [],
        },
        false,
        rec => !input.instance || rec.key === input.instance,
      ),
    )
    return {
      level,
      tools,
      sessionId,
      fromOwner,
      authority: session.authority,
      target,
      scopeKey: JSON.stringify([chat.chatId, userId, selfId, session.authority]),
    }
  }

  route('/modules/tools', async (req) => {
    const context = await simulatedTools(query(req))
    if (!context) return { ok: false, message: '机器人已离线或账号已变更，请重新选择。' }
    const { level, tools, authority, target, scopeKey } = context
    return {
      ok: true,
      authority,
      target,
      scopeKey,
      level,
      list: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
    }
  })
  route('/modules/tool', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 请求' }
    const b = await readBody(req)
    if (!b || typeof b.name !== 'string' || !b.name.trim())
      return { ok: false, message: '请选择工具。' }
    const context = await simulatedTools(b)
    if (!context) return { ok: false, message: '机器人已离线或账号已变更，请重新选择。' }
    if (b.scopeKey !== undefined && context.scopeKey !== b.scopeKey)
      return { ok: false, message: '目标会话或权限已变化，请刷新工具后重试。' }
    const { tools, sessionId, fromOwner } = context
    const tool = resolveTurnTool<ToolDefinition>(tools, b.name)
    if (!tool) return { ok: false, message: `这个场合没有 ${b.name} 这个工具` }
    const args = b.args === undefined ? {} : b.args
    const problem = toolInputError(args, b.instance ? tool.parameters : undefined)
    if (problem) return { ok: false, message: problem }
    try {
      const { result, sent } = await hub.capture(
        () => withSessionOwner(sessionId, fromOwner, () => tool.execute(args, {})),
        { simulate: true },
      )
      return { ok: true, result, sent: sentLines(sent) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '工具执行失败。' }
    }
  })
}
