export interface TableData {
  name: string
  fields: Record<string, any>
  config: {
    primary: string | string[]
    autoInc?: boolean
    unique?: any[]
    indexes?: any[]
    foreign?: Record<string, any>
  }
  sequence: number
  rows: Record<string, any>[]
}
export interface ChannelNickname {
  type: 'group' | 'channel'
  channelId: string
  nickname: string
}

interface IdentityKey {
  platform: string
  botId: string
  kind: 'user' | 'private' | 'group' | 'channel'
  id: string
}
interface IdentityAccess {
  list(
    table: 'users' | 'channels',
    platform: string,
    botId: string,
    query: string,
    limit: number,
    offset: number,
  ): {
    rows: (IdentityKey & {
      name: string
      nickname?: string
      effective?: number
      seen: number
      channelId?: string[]
      channelNicknames?: ChannelNickname[]
    })[]
    more: boolean
  }
  validateLevel(key: IdentityKey, value: number): void

  publish(changes: { key: IdentityKey; patch: Record<string, any> | null }[]): void
}

export interface NativeBackend {
  kind: 'minato'
  open(context: { directory: IdentityAccess }): Promise<{
    service: import('minato').Database
    freeze(): Promise<() => void>
    exportTables(): Promise<TableData[]>
    close(): Promise<void>
  }>
  replace(tables: TableData[]): Promise<void>
  load(): Promise<TableData[]>
}
export interface RecordBackend {
  kind: 'records'
  load(): TableData[]
  commit(tables: TableData[], deleted: string[]): void
  replace(tables: TableData[]): void
  legacyJournal?: string
  initialized(): boolean
}
