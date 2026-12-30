import { botKey } from '../core/bot/instance/registry.ts'
import type { Target, TargetType } from '../types/core/target.ts'

export interface PersonaTarget {
  platform: string
  botId?: string
  type?: TargetType | 'user'
  id?: string
}
export function bindingKey(scope: PersonaTarget): string {
  return JSON.stringify([scope.platform, scope.botId || '', scope.type || '', scope.id || ''])
}

export function boundPersona(
  cfg: { persona?: { current?: string } },
  _target: Target,
  _senderId = '',
): string {
  return cfg.persona?.current || ''
}

// Management pages have no room policy. Match the configured instance, including
// offline accounts, without changing the identity of pre-existing storage.
export function panelPersonas(ctx, connections?: Record<string, any>[]) {
  const result = new Map<string, string>()
  const overrides = ctx.root.config.adapterChat
  if (!overrides || !Object.keys(overrides).length) return result
  const rows = connections ?? ctx.services?.get?.('bot-connections')?.list?.()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = row?.id || row?.botId || row?.instanceId
    const persona = overrides[row?.instanceId || row?.instance]?.personaId
    if (persona && id && row.platform) result.set(botKey(row.platform, id), persona)
  }
  return result
}
