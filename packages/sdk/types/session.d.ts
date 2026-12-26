import type { Element, SendOptions, Target, MessageQuote, MessageEvent, User } from './platform.js'
import type { ConnectedBot as Bot } from './platform.js'

export interface Session {
  readonly selfId: string
  readonly author: User
  readonly channelName?: string
  readonly guildName?: string
  readonly event: MessageEvent
  sendQueued(content: unknown, delay?: number): Promise<string[]>
  cancelQueued(delay?: number): void
  readonly authority: number
  authorize(userId: string, level: number): Promise<void>
  readonly quote?: MessageQuote
  readonly bot: Bot
  readonly type: Target['type']
  readonly channelId: string
  readonly userId: string
  readonly userName: string
  readonly content: string
  readonly messageId?: string
  readonly replyTo?: string
  readonly sn?: number
  readonly id?: string
  readonly guildId?: string
  readonly elements: Element[]
  readonly timestamp: number
  readonly target: Target
  readonly platform: string
  readonly isDirect: boolean
  readonly isPrivate: boolean

  send(content: unknown, options?: SendOptions): Promise<string[]>
  sendPrivateMessage(userId: string, content: unknown, options?: SendOptions): Promise<unknown>
  sendMessage(channelId: string, content: unknown, options?: SendOptions): Promise<unknown>

  prompt(
    timeoutMs: number,
    options: { elements: true; signal?: AbortSignal; question?: string },
  ): Promise<Session['elements'] | null>
  prompt(
    timeoutMs?: number,
    options?: { signal?: AbortSignal; question?: string },
  ): Promise<string | null>
  promptMessage(
    timeoutMs?: number,
    options?: { signal?: AbortSignal; accept?: (session: Session) => boolean },
  ): Promise<Session | null>
  execute(text: string): Promise<PipelineResult>
}

export interface MessageDraft {
  readonly messageId?: string
  readonly platform: string
  readonly botId: string
  readonly type: Target['type']
  readonly userId: string
  readonly channelId: string
  readonly guildId?: string
  elements: Element[]
}

export interface SendEvent {
  readonly authority?: number
  review?: 'path' | 'network' | 'credential' | 'keyword' | 'invalid'
  readonly event?: MessageEvent
  readonly bot: Bot
  readonly platform: string
  readonly botId: string
  readonly type: Target['type']
  readonly target: Target
  readonly elements: Element[]
  readonly channelId?: string
  readonly userId?: string
  readonly messageId?: string
}

export type NoticeName =
  | 'poke'
  | 'guild-added'
  | 'guild-updated'
  | 'guild-removed'
  | 'guild-request'
  | 'friend-request'
  | 'friend-added'
  | 'like'
  | 'guild-member-added'
  | 'guild-member-updated'
  | 'guild-member-removed'
  | 'guild-member-request'
  | 'guild-role-created'
  | 'guild-role-updated'
  | 'guild-role-deleted'
  | 'message-deleted'
  | 'message-updated'
  | 'reaction-added'
  | 'reaction-removed'
  | 'interaction/button'
  | 'interaction/command'

export interface PlatformNotice {
  readonly bot: Bot
  readonly platform: string
  readonly botId: string
  readonly selfId: string
  readonly event: NoticeName
  readonly data: Record<string, unknown>
  readonly type: 'group' | 'private'
  readonly userId?: string
  readonly channelId?: string
  readonly guildId?: string
  readonly messageId?: string
  readonly timestamp: number
  readonly sn?: number
}

export interface PipelineResult {
  handled: boolean
  by: 'command' | 'middleware' | 'llm' | null
  value?: unknown
  error?: string
}

export type Next = () => Promise<PipelineResult>

export type Middleware = (session: Session, next: Next) => unknown | Promise<unknown>

export interface MiddlewareOptions {
  prepend?: boolean

  name?: string

  before?: string

  after?: string
}
