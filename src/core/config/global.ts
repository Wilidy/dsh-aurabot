import type { Owner } from './owners.ts'
import { normalizePermissions, type Permissions, type FileGrant } from './permissions.ts'

export interface GlobalConfig {
  permissions: Permissions
  delegatedFiles: FileGrant[]
  commandPrefixes: Array<string | null>

  middlewareAfterCommand: boolean
  owners: Owner[]
  ownerName: string
  ownerLevel: 'full' | 'social' | 'chat'
  allow: { private: string[]; groups: string[] }
}

export const GLOBAL_CONFIG_DEFAULTS: GlobalConfig = {
  permissions: normalizePermissions(),
  delegatedFiles: [],
  commandPrefixes: [null, '/'],
  middlewareAfterCommand: false,
  owners: [],
  ownerName: '主人',
  ownerLevel: 'full',
  allow: { private: [], groups: [] },
}

export function commandPrefixesOf(cfg: any): Array<string | null> {
  const list = Array.isArray(cfg?.commandPrefixes) ? cfg.commandPrefixes : []
  const cleaned = [
    ...new Set<string | null>(
      list
        .filter((x) => x === null || (typeof x === 'string' && x.trim()))
        .map((x) => (x === null ? null : x.trim())),
    ),
  ]
  return cleaned.length ? cleaned : GLOBAL_CONFIG_DEFAULTS.commandPrefixes
}
