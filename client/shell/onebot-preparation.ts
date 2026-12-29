import { instanceSettings } from '../../src/core/config/plugin-settings.ts'

const moduleId = 'adapter-onebot'
export type Preparation = { targets: { instanceId: string; selfId: string }[]; saved: boolean }

// Match by instance ID, not array index. Copies can inherit the base connection mode.
export function preparingOneBots(before, after, mod): Preparation['targets'] {
  const previous = before?.ext?.[moduleId]
  const next = after?.ext?.[moduleId]
  if (!next || after.enabled === false || mod?.enabled === false) return []
  const ids = next.instances?.filter(row => row.enabled !== false).map(row => row.id) ?? []
  if (!mod?.baseDisabled && mod?.baseEnabled !== false) ids.unshift('')
  return ids.flatMap(id => {
    if (id && !previous?.instances?.some(row => row.id === id)) return []
    const current = instanceSettings(next, [], id)
    if (current.connectionMode !== 'notrainmeow' ||
        instanceSettings(previous, [], id).connectionMode === 'notrainmeow') return []
    return [{ instanceId: id ? moduleId + '@' + id : moduleId, selfId: String(current.selfId || '').trim() }]
  })
}

export function preparationStatus(targets: Preparation['targets'], connections, runtime) {
  const rows = targets.map(target => connections?.find(row => row.instanceId === target.instanceId))
  const failed = rows.find(row => row?.status === 'error' || row?.stage === 'disabled')
  if (failed) return { kind: 'error', text: failed.reason || (failed.stage === 'disabled'
    ? '此实例已停用，请检查插件和分组开关。' : '内置 OneBot 连接失败，请查看适配器日志。') }
  const ready = rows.every((row, index) => row?.status === 'online' &&
    (!targets[index].selfId || String(row.selfId) === targets[index].selfId))
  if (ready) return { kind: 'ready', text: '内置 OneBot 已连接' }
  if (runtime?.phase === 'failed' || runtime?.phase === 'cancelled')
    return { kind: 'error', text: runtime.error || '内置协议环境未能启动，请查看适配器日志。' }
  if (['downloading', 'extracting', 'starting'].includes(runtime?.phase))
    return { kind: 'pending', text: runtime.stage || '正在准备内置协议环境…' }
  const pending = rows.find(row => row && row.status !== 'online')
  return { kind: 'pending', text: pending?.reason || (runtime?.phase === 'ready'
    ? '协议服务已启动，正在核对本机 QQ 登录状态…' : '正在初始化内置协议环境…') }
}
