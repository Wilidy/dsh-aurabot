import type { TargetType } from './target.ts'

export const messageFeedLimit = 500

export interface FeedAttachment {
  kind: 'image' | 'audio' | 'video'
  id: string
}

export type FeedPart = string | FeedAttachment
  | { kind: 'quote'; id: string; sender?: string; text?: string }
  | { kind: 'at'; id: string; name: string }
  | { kind: 'face'; id: string; name: string; emoji?: string }

/** Public task reference. The goal, inputs and worker session never enter the live feed. */
export interface FeedWork {
  id: string
  started: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  state: string
}

export interface FeedMessage {
  seq: number
  time: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  guildId?: string
  name: string
  sender: string
  userId: string
  outgoing: boolean
  text: string
  parts?: FeedPart[]
}
