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

export interface FeedMessage {
  seq: number
  time: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  name: string
  sender: string
  userId: string
  outgoing: boolean
  text: string
  parts?: FeedPart[]
}
