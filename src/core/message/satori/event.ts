import { randomUUID } from 'node:crypto'
import type { AdapterRuntime, InboundMessage } from '../../../types/adapter/adapter.ts'
import type { BotLike } from '../../../types/adapter/bot.ts'
import { loginSnapshot } from '../../bot/instance/protocol.ts'
import type { AdapterMessageContext, SatoriMessageInput } from '../../../types/adapter/satori.ts'
import type { MessageEvent } from '../../../types/core/session.ts'
import { h, toText } from '../element/element.ts'
import { fromSatori, toSatoriBody } from './satori.ts'

export function adapterMessage(input: InboundMessage) {
  const elements = input.elements?.length ? input.elements : input.content ? [h.text(input.content)] : []
  let encoded: string | undefined
  const event: SatoriMessageInput = {
    type: 'message-created',
    id: input.eventId,
    sn: input.sn,
    timestamp: input.timestamp,
    channel: { id: input.channelId, type: input.type === 'private' ? 1 : 0, name: input.channelName },
    guild: input.guildId ? { id: input.guildId, name: input.guildName } : undefined,
    user: input.author ? { ...input.author, id: input.userId } : { id: input.userId, name: input.userName },
    member: input.memberName ? { nick: input.memberName } : undefined,
    message: {
      id: input.messageId,
      created_at: input.timestamp,
      get content() { return encoded ??= toSatoriBody(elements) },
    },
  }
  const context: AdapterMessageContext = {
    scope: input.type === 'private' ? undefined : input.type,
    raw: input.raw,
    replyTo: input.replyTo,
    userName: input.userName,
    text: input.content,
    elements,
  }
  return { event, context }
}

export function emitAdapterMessage(runtime: AdapterRuntime, input: InboundMessage) {
  if (!runtime.emitSatori) return runtime.emitMessage(input)
  const { event, context } = adapterMessage(input)
  runtime.emitSatori(event, context)
}

const serials = new WeakMap<BotLike, { selfId: string; sn: number }>()
let loginSerial = 0
let eventSerial = 0

export function messageEvent(
  bot: BotLike,
  input: SatoriMessageInput,
  context: AdapterMessageContext = {},
  loginSn?: number,
): MessageEvent {
  let serial = serials.get(bot)
  if (!serial || serial.selfId !== bot.selfId || (loginSn != null && serial.sn !== loginSn)) {
    serial = { selfId: bot.selfId, sn: loginSn ?? ++loginSerial }
    serials.set(bot, serial)
  }
  const login = { ...loginSnapshot(bot), sn: serial.sn }
  const timestamp = input.timestamp ?? input.message.created_at ?? Date.now()
  const elements = context.elements ?? fromSatori(input.message.content ?? '')
  const user = input.user.is_bot === undefined ? input.user : { ...input.user, isBot: input.user.is_bot }
  return {
    id: String(input.id ?? randomUUID()),
    sn: input.sn ?? ++eventSerial,
    type: 'message-created',
    timestamp,
    login,
    user,
    channel: input.channel,
    guild: input.guild,
    member: input.member,
    message: {
      id: input.message.id,
      created_at: input.message.created_at ?? timestamp,
      get content() { return input.message.content ?? '' },
      elements,
    },
  }
}

export function inboundFromEvent(
  event: SatoriMessageInput | MessageEvent,
  context: AdapterMessageContext,
): InboundMessage {
  const { channel, guild, message, user } = event
  const elements = 'elements' in message ? message.elements : fromSatori(message.content ?? '')
  return {
    type: channel.type === 1 ? 'private' : context.scope ?? 'group',
    channelId: channel.id,
    channelName: channel.name,
    guildId: guild?.id,
    guildName: guild?.name,
    userId: user.id,
    userName: context.userName ?? user.nick ?? user.name ?? user.id,
    author: user,
    memberName: event.member?.nick,
    messageId: message.id,
    eventId: event.id == null ? undefined : String(event.id),
    sn: event.sn,
    timestamp: event.timestamp,
    elements,
    content: context.text ?? toText(elements),
    raw: context.raw,
    replyTo: context.replyTo,
  }
}
