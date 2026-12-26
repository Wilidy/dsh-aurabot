export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export interface BotSelection {
  adapterId: string
  platform: string
  selfId: string
}
export interface ChannelSelection extends BotSelection {
  type: 'private' | 'group' | 'channel'
  channelId: string
  guildId?: string
}

export const targetText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value
export const conversation = (value: unknown): value is ChannelSelection['type'] =>
  value === 'private' || value === 'group' || value === 'channel'

export function validTarget(kind: 'bot' | 'channel', value: unknown): value is BotSelection | ChannelSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  const allowed = kind === 'bot' ? ['adapterId', 'platform', 'selfId'] :
    ['adapterId', 'platform', 'selfId', 'type', 'channelId', 'guildId']
  if (Object.keys(row).some(key => !allowed.includes(key))) return false
  return targetText(row.adapterId) && UUID.test(row.adapterId) && targetText(row.platform) && targetText(row.selfId) &&
    (kind === 'bot' || conversation(row.type) && targetText(row.channelId) &&
      (row.guildId === undefined || targetText(row.guildId)))
}

export function targetSchema(channel: boolean) {
  const id = { type: 'string', minLength: 1 }
  return {
    type: 'object',
    properties: {
      adapterId: { ...id, pattern: UUID.source }, platform: id, selfId: id,
      ...(channel && { type: { enum: ['private', 'group', 'channel'] }, channelId: id, guildId: id }),
    },
    required: ['adapterId', 'platform', 'selfId', ...(channel ? ['type', 'channelId'] : [])],
    additionalProperties: false,
  }
}
