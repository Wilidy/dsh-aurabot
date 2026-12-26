import { randomUUID } from 'node:crypto'
import { adapterMessage, messageEvent } from '../message/satori/event.ts'
import { enqueueSend, cancelSends } from './send-queue.ts'
import type { MessageEvent } from '../../types/core/session.ts'
import type { ConnectedBot as BotLike } from '../../types/adapter/protocol.ts'
import type { SendOptions, User } from '../../types/adapter/bot.ts'
import type { Element } from '../../types/core/element.ts'
import type { PipelineResult, PipelineRunner } from '../../types/plugin/pipeline.ts'
import type { MessageQuote, SessionInit, SessionLike } from '../../types/core/session.ts'
import type { Target, TargetType } from '../../types/core/target.ts'
import { acknowledged, sentIds, observeChannel, withSendSession } from '../bot/send-events.ts'
import { targetOfBot } from '../bot/index.ts'
import type { InboundMessage } from '../../types/adapter/adapter.ts'
import { assertCommandActive, waitForMessage } from './prompt.ts'
import { h, isElement, normalize, toText } from '../message/element/element.ts'

export type { SessionInit, SessionLike } from '../../types/core/session.ts'

export interface ExecuteResult {
  handled: boolean
  value?: unknown
}

export const SENT_LOG_MAX = 5
export const SENT_TEXT_MAX = 300

function sentTextOf(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (isElement(content) || Array.isArray(content)) {
    try {
      return toText(content as never).trim()
    } catch {
      return ''
    }
  }
  return String(content ?? '').trim()
}

const resumable = new WeakMap<Session, () => boolean>()
export function canResume(session: Session): boolean {
  return resumable.get(session)?.() === true
}

export class Session implements SessionLike {
  readonly author: User
  readonly channelName?: string
  readonly guildName?: string
  readonly event: MessageEvent
  get selfId() {
    return this.bot.selfId
  }
  readonly authority: number
  private readonly grant?: SessionInit['grant']
  readonly bot: BotLike
  readonly type: TargetType
  readonly channelId: string
  readonly userId: string
  readonly userName: string
  readonly content: string
  reparsed = false
  readonly sn?: number
  readonly messageId?: string
  readonly replyTo?: string
  get id() {
    return this.messageId
  }
  readonly guildId?: string
  readonly elements: Element[]
  readonly timestamp: number
  readonly raw?: unknown
  readonly quote?: MessageQuote
  readonly parent?: Session
  readonly target: Target
  readonly pipeline?: PipelineRunner

  sentCount = 0

  readonly sentLog: Array<{ text: string; at: number }> = []

  constructor(init: SessionInit, parent?: Session) {
    this.grant = parent?.grant ?? init.grant
    this.authority = parent?.authority ?? init.authority ?? 1
    this.quote = init.quote
    this.raw = init.raw
    this.parent = parent
    this.bot = init.bot
    this.type = init.type
    this.channelId = init.channelId
    this.userId = init.userId
    this.userName = init.userName ?? ''
    this.content = init.content
    this.messageId = init.messageId
    this.replyTo = init.replyTo
    this.sn = init.sn
    this.guildId = init.guildId
    this.elements = init.elements ?? (init.content ? [h.text(init.content)] : [])
    this.timestamp = init.timestamp ?? Date.now()
    this.target = targetOfBot(
      init.bot,
      init.type,
      init.type === 'private' ? init.userId : init.channelId,
    )
    this.pipeline = init.pipeline
    this.author = init.author ?? parent?.author ?? { id: this.userId, name: this.userName }
    this.channelName = init.channelName ?? parent?.channelName
    this.guildName = init.guildName ?? parent?.guildName
    if (parent) this.event = parent.event
    else if (init.event) this.event = init.event
    else {
      const { event, context } = adapterMessage({ ...init, timestamp: this.timestamp, elements: this.elements })
      this.event = messageEvent(this.bot, event, context)
    }
    if (!parent && this.quote) this.event.message.quote = this.quote
  }

  async authorize(userId: string, level: number): Promise<void> {
    if (!this.grant) throw new Error('此会话没有授权能力')
    await this.grant(userId, level)
  }

  get platform(): string {
    return this.bot.platform
  }

  get isDirect(): boolean {
    return this.type === 'private'
  }

  get isPrivate(): boolean {
    return this.type === 'private'
  }

  async send(content: unknown, options?: SendOptions): Promise<string[]> {
    assertCommandActive()
    this.sentCount += 1
    const replyOptions = {
      ...(this.replyTo && { replyTo: this.replyTo }),
      ...options,
      sourceUserId: this.userId,
    }
    const result = await withSendSession(this, () =>
      this.type === 'private'
        ? this.bot.sendPrivateMessage(this.userId, content, replyOptions)
        : this.bot.sendMessage(this.channelId, content, replyOptions),
    )
    if (acknowledged(result)) this.rememberSent(content)
    return sentIds(result)
  }

  sendQueued(content: unknown, delay = 0) {
    return enqueueSend(this.bot, this.target, () => this.send(content), delay)
  }

  cancelQueued(delay = 0) {
    cancelSends(this.bot, this.target, delay)
  }

  async sendPrivateMessage(
    userId: string,
    content: unknown,
    options?: SendOptions,
  ): Promise<unknown> {
    assertCommandActive()
    this.sentCount += 1
    const result = await this.bot.sendPrivateMessage(userId, content, options)
    if (acknowledged(result)) this.rememberSent(content)
    return result
  }

  async sendMessage(channelId: string, content: unknown, options?: SendOptions): Promise<unknown> {
    assertCommandActive()
    this.sentCount += 1
    const result = await this.bot.sendMessage(channelId, content, options)
    if (acknowledged(result)) this.rememberSent(content)
    return result
  }

  private rememberSent(content: unknown): void {
    const text = sentTextOf(content)
    if (!text) return
    this.sentLog.push({ text: text.slice(0, SENT_TEXT_MAX), at: Date.now() })
    while (this.sentLog.length > SENT_LOG_MAX) this.sentLog.shift()
  }

  promptMessage(
    timeoutMs = 30000,
    options: { signal?: AbortSignal; accept?: (session: SessionLike) => boolean } = {},
  ) {
    if (!this.pipeline) throw Error('当前会话没有消息管线')
    return waitForMessage(this.pipeline, this, timeoutMs, options)
  }

  prompt(
    timeoutMs: number,
    options: { elements: true; signal?: AbortSignal; question?: string },
  ): Promise<SessionLike['elements'] | null>
  prompt(
    timeoutMs?: number,
    options?: { signal?: AbortSignal; question?: string },
  ): Promise<string | null>
  async prompt(
    timeoutMs = 30000,
    options: { elements?: boolean; signal?: AbortSignal; question?: string } = {},
  ) {
    const cancelSend = options.question === undefined ? undefined : new AbortController()
    const signal =
      cancelSend && options.signal
        ? AbortSignal.any([options.signal, cancelSend.signal])
        : (cancelSend?.signal ?? options.signal)
    const pending = this.promptMessage(timeoutMs, { signal })
    if (options.question !== undefined) {
      try {
        await this.send(options.question)
      } catch (error) {
        cancelSend.abort()
        throw error
      }
    }
    const reply = await pending
    return options.elements ? (reply?.elements ?? null) : (reply?.content ?? null)
  }

  async execute(text: string): Promise<PipelineResult> {
    if (!this.pipeline) throw new Error('当前会话没有挂管线，execute 不可用')
    if (resumable.has(this) && !canResume(this))
      return { handled: false, by: null, error: '原会话的账号、访问范围或发起人权限已变化' }
    return this.pipeline.execute(this, text)
  }

  withContent(content: string): Session {
    return new Session(
      {
        bot: this.bot,
        type: this.type,
        channelId: this.channelId,
        userId: this.userId,
        userName: this.userName,
        replyTo: this.replyTo,
        messageId: canResume(this) ? 'execute-' + randomUUID() : undefined,
        content,
        guildId: this.guildId,
        pipeline: this.pipeline,
      },
      this,
    )
  }
}

export function inboundSession(
  bot: BotLike,
  message: InboundMessage,
  pipeline: PipelineRunner,
  quote?: MessageQuote,
  authority = 1,
  grant?: SessionInit['grant'],
  event?: MessageEvent,
  current?: () => boolean,
): Session {
  const elements = message.elements?.length ? normalize(message.elements) : undefined
  const content = message.content ?? (elements ? toText(elements) : '')
  const session = new Session({
    ...message,
    event,
    bot,
    pipeline,
    authority,
    grant,
    elements,
    content,
    quote,
    userName: message.userName ?? message.userId,
  })
  if (current) resumable.set(session, current)
  observeChannel(bot, message.channelId, session.target)
  return session
}

export function createSystemSession(
  bot: BotLike,
  type: TargetType,
  channelId: string,
  userId = bot.selfId,
): Session {
  return new Session({ bot, type, channelId, userId, content: '' })
}
