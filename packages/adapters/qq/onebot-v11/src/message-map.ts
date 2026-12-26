import type { Message } from '../../../../../src/types/adapter/bot.ts'
import { fromOneBot } from './element.ts'
import { toText } from '../../../../../src/core/message/element/element.ts'

export function mapMessage(raw: any, channelId: string): Message {
  const elements = fromOneBot(raw?.message ?? raw?.raw_message ?? '')
  return {
    id: String(raw?.message_id ?? ''),
    channelId: String(channelId),
    userId: String(raw?.user_id ?? raw?.sender?.user_id ?? ''),
    userName: String(raw?.sender?.card || raw?.sender?.nickname || raw?.nickname || ''),
    content: toText(elements),
    elements,
    createdAt: Number(raw?.time) ? Number(raw.time) * 1000 : undefined,
    raw,
  }
}
