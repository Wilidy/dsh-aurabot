import type { Target } from './platform.js'
import type { CommandInfo } from './commands.js'
import type { ChatModelChoice } from './services.js'

export declare namespace ownerPolicy {
  type Config = Record<string, any>
  function createMutes(): {
    muted(room: string, now?: number): boolean
    set(room: string, minutes: number): void
    clear(room: string): void
    until(room: string): number | undefined
  }
  function chatSettingsKey(target: Pick<Target, 'platform' | 'type' | 'id'>): string
  function roomSettings(cfg: Config, key?: string): Config
  function withRoomGroup(cfg: Config, key: string, group: Config): Config
  const PERM_LEVELS: readonly ['owner']
  function whitelistLevel(cfg?: Config): 'owner'
  const GROUP_RESPONSE_LABELS: Record<string, string>
  function isOwner(cfg: Config, userId: string, where?: unknown): boolean
  function groupSettingsKey(platform: string, id: string): string
  function isGroupSettingsId(id: unknown): id is string
  function planGroupSettings(cfg: Config, args: Config, platform: string): any
  function readSettings(cfg: Config, id: string, platform: string, pausedUntil?: number): Config
  const DEFAULT_GROUP_POLICY: Config
  function policyFor(global: Config, overrides: Config, groupId: string): Config
  function changePermissions(cfg: Config, options: Config, commands?: CommandInfo[]): any
  function privatePermissionCatalog(commands: CommandInfo[]): any[]
  function isChatId(id: unknown): boolean
  function scopeOfRoom(key: unknown): Pick<Target, 'platform' | 'botId'> | null
  function targetOfRoom(key: unknown): Target | null
  function chatEffortFor(cfg: Config, chatId: string, model: ChatModelChoice): string | undefined
  const chatKey: RegExp
  function effortId(value: unknown): boolean
  function saveEffort(
    cfg: Config,
    chatId: string,
    model: ChatModelChoice,
    effort: string,
    setConfig: (cfg: Config) => unknown,
  ): void
  function ownerId(cfg: Config): string
  function ownerAuthorizationRevision(cfg: Config): string
}
