import { assertSendable } from '../../module/context/execution.ts'
import type { Element } from '../../../types/core/element.ts'
import type { SendEvent } from '../send-events.ts'
import type { BotLike, SendOptions } from '../../../types/adapter/bot.ts'
import { acknowledged, type createSendEvents } from '../send-events.ts'
import { isElement, normalize } from '../../message/element/element.ts'
import {
  needsVoiceResolve,
  resolveVoice,
  type VoiceResolver,
} from '../../message/element/voice-element.ts'

import type { AdapterBot, ConnectedBot } from '../../../types/adapter/protocol.ts'
import { botUser, protocolMethods } from './protocol.ts'

export interface WrapAdapterBotOptions {
  instanceId?: string
  inRange?: (type: 'private' | 'channel', id: string) => boolean
  inboundEvents?: readonly string[]
  allowed: () => boolean
  log: (message: string) => void
  error?: (message: string) => void
  events?: ReturnType<typeof createSendEvents>
  canSend?: (event: SendEvent) => boolean
  transform?: (
    nodes: Element[],
    bot: BotLike,
    session?: SendEvent,
  ) => Promise<Element[]>
  speak?: VoiceResolver
}

export function wrapAdapterBot(bot: AdapterBot, options: WrapAdapterBotOptions): ConnectedBot {
  const supports: BotLike['supports'] = (capability, type) => bot.supports(capability, type)

  const isContent = (value: unknown): value is string | Element | Element[] =>
    typeof value === 'string' || isElement(value) || (Array.isArray(value) && value.every(isElement))

  async function render(nodes: Element[], session?: SendEvent) {
    assertSendable()
    const rendered = options.transform ? await options.transform(nodes, wrapped, session) : nodes
    return needsVoiceResolve(rendered)
      ? resolveVoice(rendered, supports('voice') ? options.speak : undefined)
      : rendered
  }

  const prepare = async (content: unknown): Promise<unknown> => {
    assertSendable()
    if (!isContent(content) || (typeof content === 'string' && !/[<&]/.test(content))) return content
    const result = await render(normalize(content))
    assertSendable()
    return result
  }

  const send = async (
    method: 'sendMessage' | 'sendPrivateMessage',
    targetId: string,
    content: unknown,
    sendOptions?: SendOptions,
  ): Promise<unknown> => {
    assertSendable()
    sendOptions?.signal?.throwIfAborted()
    const canSend = () => options.inRange?.(method === 'sendPrivateMessage' ? 'private' : 'channel', targetId) !== false
    if (!canSend()) return { ok: false, cancelled: true }
    if (!options.allowed()) {
      options.log(`总开关关着（${bot.platform} 适配器没真发）→ ${method} ${targetId}`)
      return { ok: false, simulated: true }
    }
    const valid = isContent(content)
    const plain = typeof content === 'string' && !/[<&]/.test(content)
    const elements = valid ? normalize(content) : []
    if (valid && !elements.length) return { ok: false, skipped: true }
    let event: SendEvent | undefined
    const authorized = () => !event || options.canSend?.(event) !== false
    const batches = async (data?: SendEvent) => {
      event = data
      if (!authorized()) return []
      if (!options.allowed() || !canSend()) return []
      sendOptions?.signal?.throwIfAborted()
      const input = data?.elements ?? elements
      if (!valid && !input.length) return [input]
      const nodes = plain && input.every(el => el.type === 'text') ? input : await render(input, data)
      if (!nodes.length) return []
      if (nodes.filter(el => el.type === 'voice').length < 2) return [nodes]
      const parts: Element[][] = []
      for (const node of nodes) {
        if (node.type === 'voice' || parts.at(-1)?.[0]?.type === 'voice' || !parts.length)
          parts.push([node])
        else parts.at(-1)!.push(node)
      }
      return parts
    }
    const transmit = async (nodes: Element[], changed = false) => {
      assertSendable()
      if (!options.allowed() || !canSend() || !authorized()) return { ok: false, skipped: true }
      sendOptions?.signal?.throwIfAborted()
      const payload = !valid && !changed ? content
        : plain && nodes.every(el => el.type === 'text')
          ? nodes.map(el => String(el.attrs?.content ?? '')).join('')
          : nodes
      return method === 'sendMessage'
        ? bot.sendMessage(targetId, payload, sendOptions)
        : bot.sendPrivateMessage(targetId, payload, sendOptions)
    }
    if (options.events) return options.events(
      wrapped,
      method === 'sendPrivateMessage' ? 'private' : 'channel',
      targetId,
      elements,
      transmit,
      batches,
    )
    const results = []
    for (const batch of await batches()) {
      const result = await transmit(batch)
      if (!acknowledged(result)) return result
      results.push(result)
    }
    if (!results.length) return { ok: false, skipped: true }
    return results.length === 1 ? results[0] : results
  }

  const overrides = {
    get sid() {
      return `${bot.platform}:${bot.selfId}` as const
    },
    get userId() {
      return bot.selfId
    },
    get user() {
      return botUser(wrapped, bot)
    },
    get name() {
      return this.user.name
    },
    get nick() {
      return this.user.nick
    },
    get avatar() {
      return this.user.avatar
    },
    get isActive() {
      return bot.status === 'connecting' || bot.status === 'online'
    },
    ...(options.instanceId && { id: options.instanceId }),
    supports,
    supportsEvent: (event: string) => {
      if (['login-added', 'login-updated', 'login-removed'].includes(event)) return true
      return bot.supportsEvent?.(event) ?? options.inboundEvents?.includes(event)
    },
    sendMessage: (channelId: string, content: unknown, sendOptions?: SendOptions) =>
      send('sendMessage', channelId, content, sendOptions),
    sendPrivateMessage: (userId: string, content: unknown, sendOptions?: SendOptions) =>
      send('sendPrivateMessage', userId, content, sendOptions),
  }

  const protocol = protocolMethods(
    bot,
    () => wrapped,
    options.allowed,
    options.error ?? options.log,
    prepare,
  )
  const wrapped = new Proxy(bot, {
    get(target, prop) {
      if (typeof prop === 'string' && protocol.has(prop)) return protocol.get(prop)
      if (Object.hasOwn(overrides, prop))
        return (overrides as Record<string | symbol, unknown>)[prop]
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target)
    },
  }) as ConnectedBot
  return wrapped
}
