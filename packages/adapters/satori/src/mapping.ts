import type {
  Channel,
  ChannelType,
  Guild,
  GuildMember,
  Message,
  ReplyElements,
  User,
} from '../../../../src/types/adapter/bot.ts'
import type { Element } from '../../../../src/types/core/element.ts'
import { normalize, toText } from '../../../../src/core/message/element/element.ts'
import { fromSatori, toSatoriBody } from '../../../../src/core/message/satori/satori.ts'
import { isAbsolute } from 'node:path'
import { mediaBlob } from '../../messaging.ts'

export const CHANNEL_DIRECT = 1

export async function render(
  content: unknown,
  prepare?: (body: string) => string | Promise<string>,
  declared?: ReplyElements,
): Promise<string> {
  async function visit(elements: Element[]): Promise<Element[]> {
    const nodes: Element[] = []
    for (let element of elements) {
      if (
        (element.type === 'poke' || element.type.includes(':')) &&
        !Object.hasOwn(declared ?? {}, element.type)
      )
        continue
      if (element.children?.length) {
        const children = await visit(element.children)
        if (!children.length) continue
        element = { ...element, children }
      }
      if (!prepare && ['image', 'img', 'file', 'voice', 'audio', 'video'].includes(element.type)) {
        const src = String(element.attrs.url ?? element.attrs.src ?? '')
        if (isAbsolute(src) || /^(?:file:|base64:\/\/)/i.test(src)) {
          const kind = ['image', 'img'].includes(element.type)
            ? 'image'
            : ['voice', 'audio'].includes(element.type)
              ? 'audio'
              : 'other'
          const blob = await mediaBlob(src, undefined, kind)
          const source =
            'data:' +
            blob.type +
            ';base64,' +
            Buffer.from(await blob.arrayBuffer()).toString('base64')
          const { src: _, ...attrs } = element.attrs
          element = { ...element, attrs: { ...attrs, url: source } }
        }
      }
      nodes.push(element)
    }
    return nodes
  }
  const body = toSatoriBody(await visit(normalize(content as Parameters<typeof normalize>[0])))
  return prepare ? prepare(body) : body
}

const CHANNEL_TYPES: Record<number, ChannelType> = {
  0: 'text',
  1: 'direct',
  2: 'category',
  3: 'voice',
}

export function channelData(channel: Partial<Channel>) {
  const types = { text: 0, direct: 1, category: 2, voice: 3 }
  return {
    name: channel.name,
    type: channel.type && types[channel.type],
    parent_id: channel.parentId,
  }
}
export function mapGuild(row: any): Guild {
  return { id: String(row?.id ?? ''), name: row?.name, avatar: row?.avatar, raw: row }
}
export function mapMember(row: any): GuildMember {
  return {
    user: mapUser(row?.user ?? row),
    nick: row?.nick,
    roles: row?.roles?.map(String),
    joinedAt: row?.joined_at,
    raw: row,
  }
}

export function rowsOf(value: any): any[] {
  if (Array.isArray(value)) return value
  return Array.isArray(value?.data) ? value.data : []
}

export function mapUser(raw: any, fallbackId = ''): User {
  return {
    id: String(raw?.id ?? fallbackId),
    name: raw?.name,
    nick: raw?.nick,
    avatar: raw?.avatar,
    isBot: Boolean(raw?.is_bot),
    raw,
  }
}

export function mapChannel(raw: any, fallbackId = ''): Channel {
  return {
    id: String(raw?.id ?? fallbackId),
    type: CHANNEL_TYPES[Number(raw?.type)] ?? 'text',
    name: raw?.name,
    guildId: raw?.guild_id == null ? undefined : String(raw.guild_id),
    parentId: raw?.parent_id == null ? undefined : String(raw.parent_id),
    raw,
  }
}

export function mapMessage(raw: any, channelId: string): Message {
  const elements = fromSatori(String(raw?.content ?? ''))
  return {
    id: String(raw?.id ?? ''),
    channelId: String(raw?.channel?.id ?? channelId),
    userId: String(raw?.user?.id ?? ''),
    userName: raw?.member?.nick || raw?.user?.nick || raw?.user?.name,
    content: toText(elements),
    elements,
    createdAt: Number(raw?.created_at) || undefined,
    raw,
  }
}
