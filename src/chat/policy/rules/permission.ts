import { isChannelId, isChatId } from '../../../core/bot/id.ts'
import { ownerId } from '../../../core/config/owners.ts'
import { delegatedCommandCatalog, isDelegatedCommandKey } from './delegation.ts'

type ChangePermissionsOptions = Partial<Record<'id' | 'kind' | 'changes', any>>

export function privatePermissionCatalog(commands) {
  return [
    { key: 'chat', label: '允许私聊', description: '关闭后，下面的授权会暂停，重新开启即可恢复' },
    ...delegatedCommandCatalog(commands),
  ]
}

function permissionLocation(key, kind) {
  if (key === 'chat') return ['allow', kind === 'group' ? 'groups' : 'private']
  if (kind !== 'private') return null
  return isDelegatedCommandKey(key) ? ['commandAllow', key] : null
}

export function changePermissions(
  cfg,
  { id, kind = 'private', changes }: ChangePermissionsOptions = {},
  commands?,
) {
  if (
    !['private', 'group'].includes(kind) ||
    !(kind === 'group' ? isChannelId(id) : isChatId(id))
  ) {
    return { ok: false, message: '请输入用户 ID 或群 ID' }
  }
  if (kind === 'private' && String(ownerId(cfg)) === id)
    return { ok: false, message: '主人权限请在主人设置中管理' }
  if (
    !changes ||
    typeof changes !== 'object' ||
    Array.isArray(changes) ||
    !Object.keys(changes).length
  ) {
    return { ok: false, message: '请选择要修改的权限' }
  }
  const allowed = new Set(privatePermissionCatalog(commands).map(({ key }) => key))
  const next = { ...cfg }
  for (const [key, enabled] of Object.entries(changes)) {
    const location = permissionLocation(key, kind)
    if (!location || typeof enabled !== 'boolean' || (enabled && !allowed.has(key))) {
      return {
        ok: false,
        message: `无法${enabled ? '授予' : '修改'}权限 ${key}。请在控制台查看可授权的功能。`,
      }
    }
    const [section, listKey] = location
    const list = (next[section]?.[listKey] || []).map(String)
    next[section] = {
      ...next[section],
      [listKey]: enabled ? [...new Set([...list, id])] : list.filter((value) => value !== id),
    }
  }
  return { ok: true, config: next }
}

