import type { ChannelNickname } from '../../types/plugin/database.ts'
import type { TargetType } from '../../types/core/target.ts'
import { type InboundAccess } from '../../chat/inbound/filter/global-access.ts'
import { type Owner } from '../config/owners.ts'

export type SubjectKind = 'user' | TargetType
export interface SubjectKey {
  platform: string
  botId: string
  kind: SubjectKind
  id: string
}
export interface IdentityRow extends SubjectKey {
  name: string
  alias: string
  nickname: string
  level: number | null
  seen: number
  channelId: string[]
  botReviewed: boolean
  is_bot: boolean
  channelNicknames: ChannelNickname[]
}
export type Scope = Pick<SubjectKey, 'platform' | 'botId'>
export type Incoming = {
  type: TargetType
  channelId: string
  userId: string
  userName?: string
  memberName?: string
  author?: { isBot?: boolean; name?: string; nick?: string }
  channelName?: string
}
export type OwnerConfig = { owners?: Owner[]; inboundAccess?: InboundAccess }

declare module 'minato' {
  interface Tables {
    identity_subject: IdentityRow
  }
}

export const identityModel = {
  platform: 'string',
  botId: 'string',
  kind: 'string',
  id: 'string',
  name: 'string',
  alias: 'string',
  nickname: 'string',
  level: { type: 'integer', nullable: true, initial: null },
  seen: 'double',
  channelId: { type: 'json', initial: [] },
  botReviewed: { type: 'boolean', initial: false },
  is_bot: { type: 'boolean', initial: false },
  channelNicknames: { type: 'json', initial: [] },
} as const
export const identityKeys = ['platform', 'botId', 'kind', 'id'] as const
export const keyOf = (key: SubjectKey) => JSON.stringify(identityKeys.map((k) => key[k]))
export function normalizeChannelIds(raw: unknown): string[] {
  let source = raw
  if (typeof source === 'string') {
    const trimmed = source.trim()
    if (!trimmed) return []
    try {
      source = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  if (!Array.isArray(source)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of source) {
    const id = String(item ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}
export function channelLabel(name: unknown, id: string) {
  const text = typeof name === 'string' ? name.trim() : ''
  return text === id ? '' : text
}

export function normalizeNicknames(raw: unknown): ChannelNickname[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item) =>
    (item?.type === 'group' || item?.type === 'channel') &&
    typeof item.channelId === 'string' && item.channelId &&
    typeof item.nickname === 'string' && item.nickname.trim(),
  )
}

export type Patch = Partial<Omit<IdentityRow, keyof SubjectKey>>
export type Change = { key: SubjectKey; patch: Patch | null }
