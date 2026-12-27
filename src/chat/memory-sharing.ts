import { inRange, type AdapterRange } from '../core/bot/adapter-range.ts'
import type { Target } from '../types/core/target.ts'
import { roomOf, targetOfRoom } from '../core/bot/room.ts'
import { isOwnerRoom, type Owner } from '../core/config/owners.ts'
import { listMembership, type InboundAccess } from './inbound/filter/global-access.ts'
type PersonaResolver = (target: Target, selfId: string, sender?: string) => string[]
const routes = Symbol('memoryPersonaRoutes')
export type SharingPolicy = {
  [routes]?: PersonaResolver
  persona?: { current?: string }
  adapterRanges?: Record<string, AdapterRange>
  owners?: Owner[]
  inboundAccess?: InboundAccess
  canvasPluginPresetsV3?: boolean
  modules?: Record<string, { enabled?: boolean; removed?: boolean }>
  memory?: { enabled?: boolean; chatImpression?: boolean; sharing?: string; sharedGroups?: string[] }
  group?: { ownerBrief?: { enabled?: boolean; groups?: string[] } }
  debug?: boolean
}
export function sharingPolicy<T extends SharingPolicy>(cfg: T, chat?: { matchingPersonas?: PersonaResolver }): T {
  const resolve = chat?.matchingPersonas
  return resolve ? { ...cfg, [routes]: resolve } : cfg
}

export function groupPersonas(cfg: SharingPolicy, target: Target, self: string, sender = '') {
  return cfg[routes]?.(target, self, sender) ?? [cfg.persona?.current || 'dafeiyu']
}

function matches(cfg: SharingPolicy, target: Target, self: string, persona: string) {
  return cfg[routes] ? groupPersonas(cfg, target, self).includes(persona) :
    !cfg.persona?.current || cfg.persona.current === persona
}

export function authorizedGroup(
  cfg: SharingPolicy,
  platform: string,
  botId: string,
  channelId: string,
) {
  const selected = cfg.memory?.sharedGroups ?? cfg.group?.ownerBrief?.groups
  return (
    inRange(cfg.adapterRanges?.[botId], 'group', channelId) &&
    (!selected?.length || selected.includes(channelId)) &&
    listMembership(
      cfg.inboundAccess,
      { platform, id: botId },
      { type: 'group', channelId, userId: '' },
    ) === 'whitelisted'
  )
}

export function sharingMode(cfg: SharingPolicy) {
  return cfg.memory?.sharing ?? (cfg.group?.ownerBrief?.enabled === false ? 'off' : 'owner')
}

export function memoryEnabled(cfg: SharingPolicy) {
  const plugin = cfg.modules?.memory
  if (plugin?.removed || plugin?.enabled === false || (cfg.canvasPluginPresetsV3 && !plugin)) return false
  return cfg.memory?.enabled
}

export function receivesGroupMemory(cfg: SharingPolicy, chatId: string) {
  const room = roomOf(chatId)
  const mode = sharingMode(cfg)
  if (!room || mode === 'off' || cfg.debug || memoryEnabled(cfg) === false) return false
  return isOwnerRoom(cfg, chatId)
}

export function sharedGroup(cfg: SharingPolicy, source: string, selfId: string, persona: string) {
  const target = targetOfRoom(source)
  return !!target && target.type !== 'private' && !!selfId && !!persona && !cfg.debug &&
    memoryEnabled(cfg) !== false && sharingMode(cfg) !== 'off' &&
    authorizedGroup(cfg, target.platform, target.botId, target.id) &&
    matches(cfg, target, selfId, persona)
}

export function canReadGroup(cfg: SharingPolicy, destination: string, source: string,
  selfId: string, persona: string) {
  const to = targetOfRoom(destination)
  const from = targetOfRoom(source)
  return !!to && !!from && receivesGroupMemory(cfg, destination) &&
    to.platform === from.platform && to.botId === from.botId &&
    matches(cfg, to, selfId, persona) &&
    sharedGroup(cfg, source, selfId, persona)
}

export function privacyScope(cfg: SharingPolicy) {
  return JSON.stringify([cfg.owners, memoryEnabled(cfg), sharingMode(cfg), cfg.memory?.sharedGroups,
    cfg.memory?.chatImpression, cfg.adapterRanges, cfg.inboundAccess, cfg.persona?.current, cfg.debug])
}
