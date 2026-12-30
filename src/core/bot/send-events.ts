import { adapterMessage, messageEvent } from '../message/satori/event.ts'
import type { MessageEvent } from '../../types/core/session.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { BotLike } from '../../types/adapter/bot.ts'
import type { Target } from '../../types/core/target.ts'
import type { SessionLike } from '../../types/core/session.ts'
import type { Element } from '../../types/core/element.ts'
import type { ReviewCategory } from './review.ts'

export interface SendEvent {
  bot: BotLike
  platform: string
  botId: string
  type: Target['type']
  channelId?: string
  guildId?: string
  userId?: string
  authority?: number
  review?: ReviewCategory
  target: Target
  elements: Element[]
  messageId?: string
  event?: MessageEvent
}

type SendContext = { bot: BotLike } & Pick<
  SessionLike,
  'platform' | 'target' | 'type' | 'channelId' | 'isPrivate'
> & Partial<Pick<SessionLike, 'userId' | 'authority' | 'guildId'>>

const conversations = new WeakMap<BotLike, Map<string, Target | null>>()
export function observeChannel(bot: BotLike, channel: string, target: Target) {
  let rooms = conversations.get(bot)
  if (!rooms) conversations.set(bot, (rooms = new Map()))
  const old = rooms.get(channel)
  rooms.delete(channel)
  rooms.set(
    channel,
    old === undefined || (old?.type === target.type && old.id === target.id) ? { ...target } : null,
  )
  if (rooms.size > 4096) rooms.delete(rooms.keys().next().value)
}
export function knownChannel(bot: BotLike, id: string) {
  return conversations.get(bot)?.get(id)
}

type DeliveredContent = { bot: BotLike; id: string; elements?: Element[]; review?: ReviewCategory }
const deliveryContent = new AsyncLocalStorage<DeliveredContent>()
export async function captureSentContent<T>(bot: BotLike, id: string, send: () => Promise<T>) {
  const record: DeliveredContent = { bot, id }
  const result = await deliveryContent.run(record, send)
  return { result, elements: record.elements, review: record.review }
}

const receipts = new WeakSet<string[]>()
export function sentIds(result: unknown): string[] {
  const ids = acknowledged(result)
    ? messageIds(result).flatMap((receipt) => (receipt.id ? [receipt.id] : []))
    : []
  receipts.add(ids)
  return ids
}
export function isSendReceipt(value: unknown) {
  return Array.isArray(value) && receipts.has(value)
}

const current = new AsyncLocalStorage<SendContext>()
export function withSendTarget<T>(bot: BotLike, target: Target, send: () => T): T {
  return current.run(
    {
      bot,
      platform: target.platform,
      target,
      type: target.type,
      channelId: target.type === 'private' ? undefined : target.id,
      isPrivate: target.type === 'private',
    },
    send,
  )
}
export const currentSendSession = () => current.getStore()
export const withSendSession = <T>(session: SessionLike, send: () => T): T =>
  current.run(session, send)

export function acknowledged(result: unknown): boolean {
  if (result === false || result === null) return false
  if (!result || typeof result !== 'object') return true
  const receipt = result as Record<string, unknown>
  return (
    receipt.ok !== false &&
    !receipt.simulated &&
    !receipt.queued &&
    !receipt.skipped &&
    !receipt.cancelled
  )
}

export function messageIds(result: unknown): Array<{ id?: string; channelId?: string }> {
  if (!acknowledged(result)) return []
  if (Array.isArray(result)) return result.flatMap(messageIds)
  if (typeof result === 'string' || typeof result === 'number') return [{ id: String(result) }]
  if (!result || typeof result !== 'object') return []
  const receipt = result as {
    id?: unknown
    message_id?: unknown
    channel?: { id?: string }
    channelId?: string
  }
  const id = receipt.id ?? receipt.message_id
  return id == null ? [] : [{ id: String(id), channelId: receipt.channel?.id ?? receipt.channelId }]
}

export function createSendEvents(
  claim: (event: string, data: SendEvent) => Promise<boolean>,
  emit: (event: string, data: SendEvent) => void,
) {
  return async function deliver(
    bot: BotLike,
    type: Target['type'],
    id: string,
    elements: Element[],
    send: (elements: Element[], changed: boolean) => Promise<unknown>,
    prepare?: (data: SendEvent) => Promise<Element[][]>,
  ) {
    const context = current.getStore()
    const same =
      context?.bot.id === bot.id &&
      context.platform === bot.platform &&
      context.target.id === id &&
      context.isPrivate === (type === 'private')
    const known = !same && type === 'channel' ? knownChannel(bot, id) : null
    const target: Target = {
      platform: bot.platform,
      botId: bot.id,
      id,
      type: same ? context.type : known?.type === 'group' ? 'group' : type,
    }
    const data: SendEvent = {
      bot,
      target,
      platform: bot.platform,
      botId: bot.id,
      type: target.type,
      channelId: same ? context.channelId : type === 'private' ? undefined : id,
      userId: type === 'private' ? id : same ? context.userId : undefined,
      ...(same && context.guildId && { guildId: context.guildId }),
      ...(same && context.authority !== undefined && { authority: context.authority }),
      elements: structuredClone(elements),
    }
    const event: SendEvent = {
      ...data,
      target: { ...target },
      elements: structuredClone(data.elements),
    }
    const before = JSON.stringify(event.elements)
    if (await claim('before-send', event)) {
      const observer = deliveryContent.getStore()
      if (event.review && observer?.bot.id === bot.id && observer.bot.platform === bot.platform && observer.id === id)
        observer.review = event.review
      return { ok: false, cancelled: true }
    }
    const after = JSON.stringify(event.elements)
    const changed = before !== after
    if (changed) {
      data.elements = structuredClone(event.elements)
      if (!data.elements.length) return { ok: false, skipped: true }
    }
    const login = bot.selfId
    const batches = prepare ? await prepare(data) : [data.elements]
    if (!batches.length) return { ok: false, skipped: true }
    const results: unknown[] = []
    for (const elements of batches) {
      if (bot.selfId !== login) break
      const result = await send(elements, changed)
      results.push(result)
      await report({ ...data, elements }, result)
      if (!acknowledged(result)) return result
    }
    if (!results.length) return { ok: false, skipped: true }
    return results.length === 1 ? results[0] : results

    async function report(data: SendEvent, result: unknown) {
      if (acknowledged(result) && bot.selfId === login) {
        const observer = deliveryContent.getStore()
        if (
          observer &&
          observer.bot.id === bot.id &&
          observer.bot.platform === bot.platform &&
          observer.id === id
        )
          observer.elements = [...(observer.elements ?? []), ...data.elements]
        const ids = messageIds(result)
        const emitted = new Set<string>()
        for (const receipt of ids.length ? ids : [{}]) {
          const channelId = receipt.channelId ?? data.channelId
          const key = JSON.stringify([channelId, receipt.id])
          if (emitted.has(key)) continue
          emitted.add(key)
          const sent = adapterMessage({
            type: target.type,
            channelId: channelId ?? target.id,
            ...(channelId === data.channelId && data.guildId && { guildId: data.guildId }),
            userId: login,
            author: { id: login, isBot: true },
            elements: data.elements,
            messageId: receipt.id,
          })
          await emit('send', {
            ...data, channelId, ...(channelId !== data.channelId && { guildId: undefined }), messageId: receipt.id,
            event: messageEvent(bot, sent.event, sent.context),
          })
        }
      }
    }
  }
}
