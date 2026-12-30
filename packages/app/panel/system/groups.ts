import { canvasCatalog } from '../../../../src/core/config/state/files.ts'
import { configRevision } from '../../../../src/core/config/index.ts'
import { UUID } from '../../../../src/core/config/canvas/tree.ts'
import type { TreeEdit } from '../../../../src/core/config/canvas/edit.ts'

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw Error('分组或实例 ID 无效')
  return value
}

function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw Error('请输入分组名称')
  return value.trim()
}

function parseMove(item) {
  if (item?.type !== 'move') throw Error('移动参数无效')
  return { type: 'move' as const, id: uuid(item.id), groupId: uuid(item.groupId),
    before: item.before === undefined ? undefined : uuid(item.before) }
}

function parseChange(change): Exclude<TreeEdit, { type: 'disable' }> {
  switch (change?.type) {
    case 'add':
      return { type: 'add', parentId: uuid(change.parentId), label: label(change.label) }
    case 'move': return parseMove(change)
    case 'moveInstances':
      if (!Array.isArray(change.ids) || !change.ids.length) throw Error('请选择要移入的配置')
      return { type: 'moveInstances', ids: change.ids.map(uuid), groupId: uuid(change.groupId) }
    case 'moves':
      if (!Array.isArray(change.items) || !change.items.length || change.items.length > 32) throw Error('移动数量无效')
      return { type: 'moves', items: change.items.map(parseMove) }
    case 'update': {
      const { enabled, label: name } = change
      if (enabled === undefined && name === undefined) throw Error('请指定分组名称或开关')
      if (enabled !== undefined && typeof enabled !== 'boolean') throw Error('分组开关无效')
      return { type: 'update', id: uuid(change.id), enabled, label: name === undefined ? undefined : label(name) }
    }
    case 'remove':
      return { type: 'remove', id: uuid(change.id) }
    default:
      throw Error('无效的分组操作')
  }
}

export function registerGroupRoutes({ route, readBody }, mods) {
  route('/modules/tree', (req) => {
    if (req.method !== 'GET') return { ok: false, message: '请使用 GET' }
    return { ok: true, ...canvasCatalog(), configRevision: configRevision() }
  })

  route('/modules/tree/edit', async (req) => {
    if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
      return { ok: false, message: '请使用 POST JSON 请求' }
    try {
      const { revision, change, configRevision: expected, dirty = [] } = await readBody(req) ?? {}
      if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(dirty))
        throw Error('无效的分组请求')
      const pending = new Set<string>(dirty.map(uuid))
      let copy
      let created
      let undo
      if (change?.type === 'scope' || change?.type === 'undo') {
        if (expected !== configRevision()) throw Error('设置已更新，请刷新后重试')
        const result = await mods.editScope(change.type === 'undo' ?
          { type: 'undo', token: change.token } :
          { type: 'scope', label: label(change.label), rule: change.rule,
            id: change.id !== undefined ? uuid(change.id) : undefined,
            parentId: change.parentId !== undefined ? uuid(change.parentId) : undefined,
            personaId: change.personaId, allowOverrides: change.allowOverrides === true }, revision, pending)
        created = result.groupId
        undo = result.undo
      } else if (change?.type === 'reload') {
        await mods.reloadBranch(uuid(change.id), revision, pending)
      } else if (change?.type === 'instance') {
        if (typeof change.moduleId !== 'string' || !change.moduleId) throw Error('插件名称无效')
        if (change.moduleId === 'chat') throw Error('聊天已并入适配器，请在「对话与回复」中设置。')
        // A market click can race another tab or a just-finished plugin install.
        // Ordinary picker actions still create a separate copy.
        if (change.reuse === true) {
          const matches = canvasCatalog().instances.filter(row => row.moduleId === change.moduleId)
          created = (matches.find(row => !row.instance) || matches[0])?.id
        }
        created ??= await mods.addGroupInstance(change.moduleId, uuid(change.groupId), revision)
      } else if (change?.type === 'copy') {
        if (change.preview !== undefined && typeof change.preview !== 'boolean')
          throw Error('复制选项无效')
        copy = mods.cloneGroup({ id: uuid(change.id), revision, dirty: pending, preview: change.preview })
      } else {
        if (change?.type === 'moveInstances' && expected !== configRevision()) throw Error('设置已更新，请刷新后重试')
        const saved = await mods.changeGroup(parseChange(change), revision, pending)
        undo = mods.undoToken?.(saved?.revision, revision)
      }
      return { ok: true, ...canvasCatalog(), configRevision: configRevision(), copy, created, undo }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
}
