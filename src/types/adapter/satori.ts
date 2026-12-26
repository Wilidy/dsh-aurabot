import type { User } from './bot.ts'
import type { Element } from '../core/element.ts'

export interface SatoriMessageInput {
  type: 'message-created'
  id?: string | number
  sn?: number
  timestamp?: number
  login?: { sn?: number; platform?: string; user?: { id: string } }
  channel: { id: string; type: 0 | 1; name?: string }
  guild?: { id: string; name?: string }
  user: User & { is_bot?: boolean }
  member?: { nick?: string; roles?: string[]; joined_at?: number }
  message: { id?: string; content?: string; created_at?: number }
}

export interface AdapterMessageContext {
  scope?: 'group' | 'channel'
  raw?: unknown
  replyTo?: string
  userName?: string
  text?: string
  elements?: Element[]
}
