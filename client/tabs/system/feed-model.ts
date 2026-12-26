import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import type { FeedMessage } from '../../../src/types/core/feed-message.ts'
import { accountName } from '../../core/ui/account-identity.ts'

interface Connection {
  platform: string
  id: string
  selfId: string
  instanceId: string
  status: string
  nickname?: string
  avatar?: string
}

export const isPlatformConnection = (row: Connection) => row.instanceId !== sandboxAdapterId

export interface FeedRoom {
  key: string
  id: string
  type: FeedMessage['type']
  name: string
  messages: FeedMessage[]
  last: FeedMessage
  received: number
}

export interface FeedBot {
  key: string
  platform: string
  name: string
  id: string
  avatar?: string
  online: boolean
  rooms: Map<string, FeedRoom>
}

export function groupMessages(connections: Connection[], rows: FeedMessage[], config?: unknown) {
  const bots = new Map<string, FeedBot>()
  const known = new Map<string, Connection>()
  function account(platform: string, botId: string, selfId: string, row?: Connection) {
    const key = JSON.stringify([platform, botId, selfId])
    let bot = bots.get(key)
    if (!bot) {
      row ??= known.get(key)
      bot = {
        key, platform, id: selfId || botId, name: row ? accountName(row, connections, config) : selfId || botId,
        avatar: row?.avatar, online: row?.status === 'online', rooms: new Map(),
      }
      bots.set(key, bot)
    }
    return bot
  }
  for (const row of connections) {
    if (!isPlatformConnection(row)) continue
    known.set(JSON.stringify([row.platform, row.id, row.selfId]), row)
    if (row.status === 'online')
      account(row.platform, row.id, row.selfId, row)
  }
  for (const m of rows) {
    const bot = account(m.platform, m.botId, m.selfId)
    const key = JSON.stringify([bot.key, m.type, m.room])
    let room = bot.rooms.get(key)
    if (!room) {
      room = { key, id: m.room, type: m.type, name: m.room, messages: [], last: m, received: 0 }
    }
    if (m.name && m.name !== m.room) room.name = m.name
    room.messages.push(m)
    room.last = m
    if (!m.outgoing) room.received = m.seq
    bot.rooms.delete(key)
    bot.rooms.set(key, room)
  }
  return bots
}

export function matchingMessages(room: FeedRoom, query: string) {
  if (!query || room.name.toLowerCase().includes(query) || room.id.toLowerCase().includes(query))
    return room.messages
  return room.messages.filter(m => [m.sender, m.userId, m.text].some(s => s.toLowerCase().includes(query)))
}
