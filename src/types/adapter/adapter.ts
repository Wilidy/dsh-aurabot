import type { AdapterBot } from './protocol.ts'
import type { Element } from '../core/element.ts'
import type { TargetType } from '../core/target.ts'

export interface InboundMessage {
  type: TargetType

  channelId: string

  userId: string
  userName?: string
  memberName?: string
  guildName?: string
  eventId?: string
  author?: import('./bot.ts').User
  channelName?: string
  content?: string
  elements?: Element[]
  messageId?: string

  replyTo?: string
  sn?: number
  guildId?: string
  timestamp?: number

  raw?: unknown
}

export interface AdapterRuntime {
  signal?: AbortSignal
  platform: string
  log: (message: string) => void

  emitMessage(message: InboundMessage): void
  statusChanged?(reason?: string): void

  emitEvent?(event: string, payload: unknown): void

  speak?(text: string): Promise<string>
}

export interface AdapterInfo {
  platform: string
  id: string
  selfId: string
  status: string

  name?: string
}

export interface AdapterSpec {
  events?: readonly string[]

  platform: string

  resolvePlatform?(config: unknown): string | undefined

  name?: string

  connect(config: any, runtime: AdapterRuntime): Promise<AdapterBot>

  disconnect?(bot: AdapterBot, config: any): Promise<void>
}

export interface AdapterHandle {
  bot: import('./protocol.ts').ConnectedBot

  dispose(): Promise<void>
}
