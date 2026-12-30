import { recordStep } from '../../../src/core/message/receipt.ts'
import timers from 'node:timers'
import { consumeTurnRequest } from '../../../src/core/pipeline/turn-request.ts'
import { isSandboxBot } from '../../../src/core/config/owners.ts'
import { sharedRoomId, isSharedRoom, isPrivateRoom, roomKey } from '../../../src/core/bot/room.ts'
import { Session } from '../../../src/core/pipeline/session.ts'
import { checkAllowed, groupResponseMode } from '../../../src/chat/policy/rules/access.ts'
import { toText } from '../../../src/core/message/element/element.ts'
import type { InboundMessage } from '../../../src/types/adapter/adapter.ts'
import type { BotLike } from '../../../src/types/adapter/bot.ts'

export function createChatGateway({
  ctx,
  directory,
  logger,
  getConfig,
  engines,
  matching = (_input: unknown): any[] => [undefined],
  basic = undefined as ((session: Session) => Promise<void> | undefined) | undefined,
  claimReply,
  personaMemoryRuntime,
}) {
  const log = logger.child('chat')

  function claimPrivateReply(bot: BotLike, message: InboundMessage) {
    if (message.type !== 'private') return false
    const text = message.content ?? toText(message.elements)
    return claimReply(
      roomKey({ platform: bot.platform, botId: bot.id, type: 'private', id: message.userId }),
      message.userId,
      text,
    )
  }

  const flushing = new WeakSet<object>()
  async function flushOutbox() {
    await Promise.all(engines().list().map(flushHub))
  }
  async function flushHub(hub) {
    const bot: BotLike | undefined = hub.bot()
    if (bot?.status !== 'online' || isSandboxBot(bot) || flushing.has(hub)) return
    flushing.add(hub)
    try {
      const r = await hub.flushOutbox(
        (item) =>
          !item.incomingReply ||
          !isSharedRoom(item.chatId) ||
          groupResponseMode(getConfig(), sharedRoomId(item.chatId), { chatId: item.chatId }) ===
            'chat',
        async (item, result) => {
          if (hub.bot()?.selfId !== item.selfId) return
          if (item.proactive) {
            try {
              await hub.noteProactive(item.chatId, item.message || [], {
                proactiveCause: item.proactive,
              })
            } catch (error) {
              logger.child('outbox').warn('补发后补记主动发言失败：', error.message)
            }
          }
          if (
            !isPrivateRoom(item.chatId) ||
            item.deliveryScope?.selfId !== bot.selfId ||
            result?.queued
          )
            return
          const sent = Array.isArray(result) ? result[0] : (result?.message_id ?? result?.id)
          personaMemoryRuntime.confirmDelivery(item.chatId, sent, item.deliveryScope)
        },
      )
      if (r.sent || r.dropped || r.left)
        log.info(
          `${bot.platform}/${bot.id} 补发队列：成功 ${r.sent}，丢弃 ${r.dropped}，剩余 ${r.left}`,
        )
    } catch (error) {
      log.warn('补发队列出错：', error.message)
    } finally {
      flushing.delete(hub)
    }
  }
  ctx.effect(
    () => {
      const handle = timers.setInterval(() => {
        flushOutbox().catch(() => {})
      }, 10_000)
      handle.unref()
      return () => timers.clearInterval(handle)
    },
    'aurabot: 补发队列',
  )

  function respond(session, registry) {
    const live =
      session instanceof Session &&
      registry.get(session.bot.id, session.bot.platform) === session.bot
    if (!live) return
    const chat = engines()
    const matches = matching(session)
    if (!matches.length && basic && !session.parent && !session.sentCount && !session.quote?.deletedAt) {
      const cfg = getConfig()
      const origin = { platform: session.bot.platform, botId: session.bot.id, userId: session.userId }
      const addressed = session.type === 'private'
        ? checkAllowed(cfg, { ...origin, kind: 'private' }).allowed
        : groupResponseMode(cfg, session.channelId, origin) === 'chat' &&
          session.elements.some(item => item.type === 'at' && String(item.attrs?.id) === session.bot.selfId)
      if (addressed && session.userId !== session.bot.selfId && session.content.trim()) {
        const result = basic(session)
        if (result) {
          recordStep(session, '已交给基础聊天服务')
          return { result }
        }
      }
    }
    const hubs = matches
      .filter(binding => !session.parent || chat.canContinue(binding))
      .map(binding => chat.hubFor(session.bot, binding)).filter(Boolean)
    if (!hubs.length) return recordStep(session, matches.length ? '聊天服务暂不可用' : '未匹配聊天实例，请检查分组和过滤器')
    if (session.sentLog?.length) {
      const chatId = roomKey(session.target)
      for (const item of session.sentLog.splice(0)) {
        try {
          for (const hub of hubs) hub.noteSaid?.(chatId, item.text)
        } catch (error) {
          log.warn('出站回写失败：', String((error as Error)?.message ?? error))
        }
      }
    }
    const requested = consumeTurnRequest(session)
    const deleted = Boolean(session.quote?.deletedAt)
    const results = hubs.map(async hub => hub.onMessage(session, deleted, requested))
    return { result: Promise.allSettled(results).then(items => {
      for (const item of items) if (item.status === 'rejected') throw item.reason
      return items[0]?.status === 'fulfilled' ? items[0].value : undefined
    }) }
  }

  return {
    flushOutbox,
    respond,
    beforeMessage: (bot: BotLike, message: InboundMessage) => claimPrivateReply(bot, message),
    beforeEvent: (event: string, payload: unknown, bot: BotLike,
      enqueue: (work: () => Promise<unknown> | void) => void) => {
      const input = { ...(payload as object), bot }
      const bindings = matching(input)
      if (!bindings.length) return
      const deliver = async (notice: unknown) => {
        const current = matching(input)
        await Promise.all(bindings.map(async binding => {
          if (current.some(item => item?.lifetime === binding?.lifetime))
            await engines().hubFor(bot, binding)?.onNotice(notice)
        }))
      }
      if (event === 'chat-notice') {
        const notice = payload as {
          type: InboundMessage['type']
          channelId: string
          userId: string
          action: string
        }
        if (
          (notice.action === 'poke' || notice.action === 'file') &&
          !directory.authority(
            { platform: bot.platform, botId: bot.id },
            {
              userId: String(notice.userId),
              type: notice.type,
              channelId: String(notice.channelId),
            },
          )
        )
          return false

        if (notice.action === 'recall') return
        enqueue(() => deliver(notice))
      }
      if (event === 'message-deleted') {
        const row = payload as {
          type: InboundMessage['type']
          channelId: string
          messageId: string
          userId?: string
          operatorId?: string
          timestamp?: number
        }
        const actor = row.operatorId || row.userId || (row.type === 'private' ? row.channelId : '')
        for (const binding of bindings) engines().hubFor(bot, binding)?.recallQuote(
          roomKey({ platform: bot.platform, botId: bot.id, type: row.type, id: row.channelId }),
          row.messageId,
        )
        if (actor) enqueue(async () => {
          if (!directory.authority({ platform: bot.platform, botId: bot.id }, { ...row, userId: String(actor) })) return
          await deliver({ ...row, action: 'recall', userId: row.userId || actor })
        })
      }
    },
  }
}
