import { hasFullAccess } from './permissions.ts'
import { oneBotAccountId, oneBotModule } from './state/onebot.ts'
import { isObj } from './state/shared.ts'
import { roomKey, roomOf } from '../bot/room.ts'

export interface Owner {
  platform: string
  userId: string
  botId?: string
  role?: 4 | 5
  note?: string
}

type OwnerSession = { platform: string; userId: string; bot: { id: string } }
type OwnerInput = { owners?: unknown }

const identifier = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''

function readOwners(value: unknown): Owner[] {
  const seen = new Set<string>()
  const rows: Owner[] = []
  for (const row of Array.isArray(value) ? value : []) {
    if (!isObj(row)) continue
    const platform = typeof row.platform === 'string' ? row.platform.trim() : ''
    const userId = identifier(row.userId)
    const botId = identifier(row.botId)
    if (!platform || !userId || (row.botId != null && row.botId !== '' && !botId)) continue
    const key = JSON.stringify([platform, userId, botId])
    if (seen.has(key)) continue
    seen.add(key)
    const note = typeof row.note === 'string' ? row.note.trim() : ''
    const account = rows.filter(
      (other) => other.platform === platform && other.botId === (botId || undefined),
    )
    const requested = row.role === 5 || (row.role !== 4 && !account.length)
    const role = requested && !account.some((other) => other.role === 5) ? 5 : 4
    rows.push({ platform, userId, role, ...(botId && { botId }), ...(note && { note }) })
  }
  return rows
}

export function ownersOf(input: OwnerInput): Owner[] {
  return readOwners(input.owners)
}

type AccountConfig = {
  owners?: Owner[]
  modules?: Record<string, { instanceBotIds?: string[]; legacyOneBotInstances?: string[] }>
}

export function accountOwners(cfg: AccountConfig, platform: string, botId: string) {
  const owners = (cfg.owners ?? []).filter((row) => row.platform === platform)
  const instances = owners.filter((row) => row.botId === botId)
  if (!botId) return owners.filter((row) => !row.botId)
  if (!owners.some((row) => !row.botId)) return instances
  const legacy = cfg.modules?.[oneBotModule]?.legacyOneBotInstances
  const managed = Object.values(cfg.modules ?? {}).some((module) =>
    module.instanceBotIds?.some((id) => oneBotAccountId(id, legacy) === botId),
  )
  if (managed) return instances
  const hasOwner = instances.some((row) => (row.role ?? 5) === 5)
  const shared = owners.filter((row) => !row.botId && !instances.some((item) => item.userId === row.userId))
  return [...instances, ...shared.map((row) => hasOwner ? { ...row, role: 4 as const } : row)]
}

export function isOwnerOf(
  cfg: AccountConfig,
  source: OwnerSession | string | number,
  platform?: string,
  botId?: string,
): boolean {
  const session = source && typeof source === 'object' ? source : undefined
  const origin = session?.platform ?? platform
  const user = identifier(session?.userId ?? source)
  const bot = session?.bot?.id ?? botId
  if (!origin || !user) return false
  return Boolean(
    (user === 'admin' && bot && sandboxAccount(origin, bot)) ||
      accountOwners(cfg, origin, bot).some((row) => row.userId === user && (row.role ?? 5) === 5),
  )
}

// Access checks also include per-bot grants from the live identity directory.
// Keep these separate from binding, primary recipient selection and directory.level itself.
type ReadRank = (platform: string, botId: string, userId: string) => number
let readRank: ReadRank | undefined
export function hasOwnerAccess(cfg: AccountConfig, user: string, platform: string, botId: string) {
  if (!platform || !user) return false
  if (readRank && botId) return hasFullAccess(readRank(platform, botId, user))
  return isOwnerOf(cfg, user, platform, botId) ||
    accountOwners(cfg, platform, botId).some(row => row.userId === user && row.role === 4)
}

export function trustedPrivateUser(platform: string, botId: string, userId: string) {
  return !!(platform && botId && userId && hasFullAccess(readRank?.(platform, botId, userId)))
}

type OwnerBot = { platform: string; id: string; status?: string }
let ownerBots: () => OwnerBot[] = () => []

let sandboxAccount: (platform: string, botId: string) => boolean = () => false

export const isSandboxAccount = (platform: string, botId: string) => sandboxAccount(platform, botId)

export function isSandboxBot(account: OwnerBot | { platform: string; botId: string } | null | undefined): boolean {
  if (!account) return false
  const { platform } = account
  const id = 'botId' in account ? account.botId : account.id
  if (isSandboxAccount(platform, id)) return true
  return platform === 'sandbox' && !ownerBots().some((bot) => bot.platform === platform && bot.id === id)
}

export function isSandboxRoom(room: unknown): boolean {
  return isSandboxBot(roomOf(room))
}

export function setOwnerBots(
  list: () => OwnerBot[],
  sandbox = (_platform: string, _id: string) => false,
  rank?: ReadRank,
) {
  readRank = rank
  ownerBots = list
  sandboxAccount = sandbox
  return () => {
    if (ownerBots === list) {
      ownerBots = () => []
      readRank = undefined
      sandboxAccount = () => false
    }
  }
}

function botFor(owner: Owner): string {
  if (owner.botId) return owner.botId
  const bots = ownerBots().filter((bot) => bot.platform === owner.platform)
  return (bots.find((bot) => bot.status === 'online') ?? bots[0])?.id ?? ''
}

export function primaryOwner(cfg: { owners?: Owner[] }): Owner | undefined {
  const live = ownerBots()
  return (
    cfg.owners?.find((row) => (row.role ?? 5) === 5 &&
      live.some((bot) => bot.platform === row.platform && (!row.botId || bot.id === row.botId)),
    ) ?? cfg.owners?.find((row) => (row.role ?? 5) === 5)
  )
}

export function ownerId(cfg: { owners?: Owner[] }): string {
  return primaryOwner(cfg)?.userId ?? ''
}

export function ownerRoom(cfg: { owners?: Owner[] }): string {
  const owner = primaryOwner(cfg)
  const botId = owner && botFor(owner)
  return botId
    ? roomKey({ platform: owner.platform, botId, type: 'private', id: owner.userId })
    : ''
}

export function mainRoom(cfg: { owners?: Owner[] }, type: 'private' | 'group', id: string): string {
  const owner = primaryOwner(cfg)
  const botId = owner && botFor(owner)
  return botId && id ? roomKey({ platform: owner.platform, botId, type, id: String(id) }) : ''
}

export const personRoom = (cfg: { owners?: Owner[] }, userId: string) =>
  mainRoom(cfg, 'private', userId)

export function isOwnerRoom(cfg: { owners?: Owner[] }, key: unknown): boolean {
  const room = roomOf(key)
  return room?.kind === 'private' && hasOwnerAccess(cfg, room.id, room.platform, room.botId)
}

export function ownersForRoom(cfg: { owners?: Owner[] }, key: unknown): string[] {
  const room = roomOf(key)
  return room ? ownersOn(cfg, room.platform, room.botId) : []
}

export function ownersOn(cfg: { owners?: Owner[] }, platform: string, botId: string): string[] {
  return accountOwners(cfg, platform, botId)
    .filter((row) => (row.role ?? 5) === 5)
    .map((row) => row.userId)
}
