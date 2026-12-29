import type { CommandPolicy } from './access-policy.ts'
import type { Owner } from './owners.ts'
import { normalizePermissions, type AccessRule, type Permissions, type FileGrant } from './permissions.ts'

export interface GlobalConfig {
  commandPolicies: CommandPolicy[]
  accessRules: AccessRule[]
  permissionVersion: number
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
  commandPolicies: [],
  accessRules: [],
  permissionVersion: 4,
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
