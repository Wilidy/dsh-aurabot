import { listMembership } from '../../chat/inbound/filter/global-access.ts'
import { accountOwners, isOwnerOf, type Owner } from '../config/owners.ts'
import {
  type SubjectKey,
  type IdentityRow,
  type Scope,
  type Incoming,
  type OwnerConfig,
  keyOf,
  type Patch,
} from './identity-model.ts'

export function createIdentityAuthority(
  rows: ReadonlyMap<string, IdentityRow>,
  config: () => OwnerConfig,
  ready: () => boolean,
  updateOwners?: (owners: Owner[]) => void,
) {
  function levels(key: SubjectKey) {
    return [
      rows.get(keyOf(key)),
      ...(key.botId ? [rows.get(keyOf({ ...key, botId: '' }))] : []),
    ].filter((r): r is IdentityRow => r?.level != null)
  }
  function owner(key: SubjectKey) {
    return key.kind === 'user' && (isOwnerOf(config(), key.id, key.platform, key.botId) ||
      accountOwners(config(), key.platform, key.botId).some(row => row.userId === key.id))
  }
  function level(key: SubjectKey): number {
    if (!ready() || key.kind !== 'user') return 0
    const membership = listMembership(
      config().inboundAccess,
      { platform: key.platform, id: key.botId },
      {
        type: 'private',
        userId: key.id,
        channelId: key.id,
      },
    )
    if (membership === 'blacklisted') return 0
    if (owner(key)) {
      const binding = accountOwners(config(), key.platform, key.botId).find(
        (row) => row.userId === key.id,
      )
      return binding?.role ?? 5
    }
    const rows = levels(key)
    if (rows.some((row) => row.level === 0)) return 0
    const grant = Number(rows.find((row) => row.botId === key.botId)?.level ?? rows[0]?.level ?? 1)
    return grant === 5 ? 4 : grant
  }
  function authority(scope: Scope, message: Incoming) {
    if (
      listMembership(
        config().inboundAccess,
        { platform: scope.platform, id: scope.botId },
        message,
      ) === 'blacklisted'
    )
      return 0
    return level({ ...scope, kind: 'user', id: message.userId })
  }
  function checkRange(value: number | null) {
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 5))
      throw new Error('权限等级范围是 0 至 5')
  }
  function protectGrant(key: SubjectKey) {
    if (key.kind === 'user' && levels(key).some((row) => Number(row.level) >= 4)) {
      throw Error('已有管理员权限，请通过授权工具或部署者控制台管理')
    }
  }
  function checkLevel(key: SubjectKey, value: number | null) {
    if (key.kind !== 'user') throw Error('只有用户可以设置权限等级')
    checkRange(value)
    protectGrant(key)
    if (owner(key) && value !== null && value !== level(key))
      throw new Error('主人权限由接入配置管理')
  }
  function writeGrant(
    key: SubjectKey,
    value: number,
    change: (key: SubjectKey, patch: Patch) => void,
  ) {
    checkRange(value)
    if (value === 5) throw Error('五级仅限通过机器人私聊验证绑定的唯一主人')
    const owners = config().owners || []
    const binding = accountOwners(config(), key.platform, key.botId).find(
      (row) => row.userId === key.id,
    )
    if (owner(key)) {
      if ((binding?.role ?? 5) === value) return
      if (
        !binding?.botId ||
        !updateOwners ||
        owners.some((row) => row.platform === key.platform && row.userId === key.id && !row.botId)
      )
        throw Error('此账号使用跨实例或内置绑定，请先在机器人设置中管理绑定')
      change(key, { level: value < 4 ? value : null })
      return () =>
        updateOwners(
          value < 4
            ? owners.filter((row) => row !== binding)
            : owners.map((row) => (row === binding ? { ...row, role: 4 as const } : row)),
        )
    } else {
      change(key, { level: value })
    }
  }
  function validateLevel(key: SubjectKey, value: number) {
    checkLevel(key, value)
    if (
      !Number.isInteger(value) ||
      (key.kind === 'user' && !owner(key) && ((!key.botId && value !== 0) || value >= 4))
    ) {
      throw Error('高权限账号需要私聊验证；跨实例规则仅用于封禁')
    }
  }
  return { levels, owner, level, authority, protectGrant, checkLevel, writeGrant, validateLevel }
}
