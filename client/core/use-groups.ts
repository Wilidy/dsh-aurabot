import { useEffect, useRef, useState } from './ui/react.ts'
import { panelGet, post } from './api/api.ts'
import { askText, askDialog } from './ui/dialog.ts'
import { groupContents } from '../../src/core/config/canvas/scope.ts'
import type { GroupCatalog } from './canvas.ts'
import { previewMove, type NavMove } from './group-order.ts'
import { visibleTree } from './console-view.ts'

type MoveBatch = { controller: AbortController; saved: GroupCatalog; preview: GroupCatalog; pending: NavMove[]; rollback: () => void }

export function useGroups(ready: boolean, revision: unknown, navigation: unknown) {
  const [tree, setTree] = useState(null as GroupCatalog | null)
  const [picker, setPicker] = useState({ id: '' as string | null, search: '', moduleId: '' })
  const pick = (id: string | null, search = '', moduleId = '') => setPicker({ id, search, moduleId })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState(0)
  const [wizard, setWizard] = useState(null)
  const latestApply = useRef(null)
  const lock = useRef(false)
  const sequence = useRef(0)
  const moves = useRef(null as MoveBatch | null)
  const latestDirty = useRef(new Set<string>())
  useEffect(() => () => {
    moves.current?.controller.abort()
    moves.current = null
  }, [])
  const refresh = () => setQuery(n => n + 1)
  useEffect(() => {
    if (!ready || lock.current) return
    const request = ++sequence.current
    const registry = new Set<AbortController>()
    panelGet('/modules/tree', { timeout: 10000, registry }).then(result => {
      if (request !== sequence.current) return
      if (result?.ok && result.rootId && Array.isArray(result.groups) && Array.isArray(result.instances)) {
        setTree(visibleTree(result))
        setError('')
      } else {
        const message = result?.reason || result?.message || '分组读取失败'
        setError(message)
      }
    })
    return () => {
      sequence.current++
      registry.forEach(controller => controller.abort())
    }
  }, [ready, revision, navigation, query])

  function connect({ reloadAccounts, dirtyIds, toast, go, tab, unsaved = false }) {
    const selected = tab.startsWith('folder:') ? tab.slice(7) : ''
    const show = (id: string) => go(id === tree?.rootId ? 'global' : 'folder:' + id)
    const dirty = new Set<string>(tree ? dirtyIds(tree.instances) : [])
    latestDirty.current = dirty
    function openScope(options) {
      if (options && unsaved) return toast('请先保存或撤销当前更改', 'err')
      setWizard(options && { ...options, revision: tree.revision, configRevision: tree.configRevision })
    }
    function offerUndo(result, message: string, restoreOrder?: () => void) {
      if (!result.undo) return
      const change = { type: 'undo', token: result.undo }
      toast(message, 'ok', { label: '撤销', run: async () => {
        const saved = await latestApply.current?.(change, result.revision, undefined, result.configRevision)
        if (saved?.ok) restoreOrder?.()
      } })
    }
    function move(change: NavMove, restoreShortcut: () => void) {
      if (!tree || (lock.current && !moves.current)) return false
      const active = moves.current
      if (active?.pending.length >= 32) {
        toast('正在保存移动，请稍后再试', 'err')
        return false
      }
      const batch: MoveBatch = active ?? { controller: new AbortController(), saved: tree, preview: tree, pending: [], rollback: restoreShortcut }
      try {
        batch.preview = previewMove(batch.preview, change)
      } catch (e) {
        toast(e.message, 'err')
        return false
      }
      if (!batch.pending.length) batch.rollback = restoreShortcut
      batch.pending.push(change)
      setTree(batch.preview)
      if (!active) {
        moves.current = batch
        lock.current = true
        sequence.current++
        setBusy(true)
        void drain(batch)
      }
      return true
    }
    async function drain(batch: MoveBatch) {
      try {
        while (batch.pending.length) {
          const items = batch.pending.splice(0)
          const rollback = batch.rollback
          const change = items.length === 1 ? items[0] : { type: 'moves', items }
          const timeout = setTimeout(() => batch.controller.abort(), 30000)
          const result = await post('/modules/tree/edit', {
            revision: batch.saved.revision, change, dirty: [...latestDirty.current],
          }, batch.controller.signal).finally(() => clearTimeout(timeout))
          if (moves.current !== batch) return
          if (!result?.ok || !Array.isArray(result.instances) || !Array.isArray(result.groups) || !Number.isSafeInteger(result.revision)) {
            rollback()
            toast(batch.controller.signal.aborted ? '保存超时，正在核对插件位置' : result?.message || '移动未保存，已恢复原位置', 'err')
            refresh()
            break
          }
          batch.saved = visibleTree(result)
          if (!batch.pending.length) offerUndo(result, '已移动', rollback)
          setError('')
        }
      } finally {
        if (moves.current === batch) {
          moves.current = null
          lock.current = false
          setTree(batch.saved)
          setBusy(false)
          void reloadAccounts().catch(() => refresh())
        }
      }
    }
    async function apply(change, expected = tree?.revision, onError?: (s: string) => void,
      expectedConfig = wizard?.configRevision ?? tree?.configRevision) {
      if (!tree || !change || lock.current) return
      const fail = (s: string) => onError ? onError(s) : toast(s, 'err')
      const scope = change.type === 'scope' || change.type === 'undo' || change.type === 'moveInstances'
      if (scope && unsaved) { fail('请先保存或撤销当前更改'); return }
      if (expected !== tree.revision || (scope && expectedConfig !== tree.configRevision)) {
        fail('分组或设置已更新，请重新操作')
        return
      }
      if (change.type === 'update' && change.enabled !== undefined) {
        const count = groupContents(tree, change.id).length
        if (count > 1) {
          const action = change.enabled ? '启用' : '停用'
          const choice = await askDialog({ title: action + '分组', accept: action,
            message: '此操作会影响本组及下级的 ' + count + ' 份配置，保留每个插件自己的开关。' })
          if (choice.action !== 'accept' || lock.current) return
        }
      }
      lock.current = true
      sequence.current++
      setBusy(true)
      try {
        const result = await post('/modules/tree/edit', {
          revision: expected, change, dirty: [...latestDirty.current], ...(scope && { configRevision: expectedConfig }),
        })
        if (!result.ok) {
          fail(result.message || '分组操作失败')
          if (result.message?.includes('未保存')) signalUnsaved(change.id)
          refresh()
          if (change.type === 'reload') await reloadAccounts()
          return
        }
        setTree(visibleTree(result))
        setError('')
        if (change.type === 'undo') {
          if (selected && !result.groups.some(g => g.id === selected)) await show(tree.rootId)
          toast('已撤销', 'ok')
        } else if (result.undo) offerUndo(result, change.type === 'scope' ? '已保存应用范围' :
          change.type === 'moveInstances' ? '已移入 ' + change.ids.length + ' 份配置' :
          change.type === 'add' ? '分组已创建' : change.type === 'remove' ? '分组已删除' : '分组已更新')
        if (change.type === 'remove' && change.id === selected)
          await show(tree.groups.find(row => row.id === change.id).parentId)
        if (change.type === 'reload') toast('重载完成', 'ok')
        if (result.copy) {
          await show(result.copy.groupId)
          const { instances, skipped } = result.copy
          toast('已复制 ' + instances + ' 份配置，副本已关闭' +
            (skipped.length ? '。跳过不可复用的插件 ' + skipped.map(x => x.moduleId).join('、') : ''))
        }
        try {
          await reloadAccounts()
        } catch {
          toast('分组已更新，账号信息暂未刷新。', 'err')
          refresh()
        }
        return result
      } catch (err) {
        fail(err.message || '分组操作失败')
        refresh()
      } finally {
        lock.current = false
        setBusy(false)
      }
    }
    async function locateCopy(moduleId: string, instance: string) {
      const result = await panelGet('/modules/tree', { timeout: 10000 })
      const row = result?.instances?.find(item => item.moduleId === moduleId && item.instance === instance)
      if (!result?.ok || !row) {
        refresh()
        return false
      }
      sequence.current++
      setTree(visibleTree(result))
      setError('')
      return true
    }
    latestApply.current = apply
    function add(parentId: string) {
      openScope({ parentId })
    }
    async function renameGroup(row) {
      const input = await askText('重命名分组', row.label, '请输入分组名称')
      if (input === null || input.trim() === row.label) return
      return apply({ type: 'update', id: row.id, label: input.trim() })
    }
    const empty = (id: string) => !tree.groups.some(g => g.parentId === id) && !tree.instances.some(i => i.groupId === id)
    async function removeGroup(row) {
      if (!empty(row.id)) return toast('只能删除空分组，请先移出组内项目', 'err')
      const result = await askDialog({
        title: '删除分组', message: '确定删除空分组「' + row.label + '」？',
        destructive: true, accept: '删除分组',
      })
      if (result.action === 'accept') return apply({ type: 'remove', id: row.id })
    }
    function pickRoot(search = '', moduleId = '') {
      if (!tree && error) {
        toast('正在重新读取插件分组', 'ok')
        refresh()
      }
      pick(null, search, moduleId)
    }
    return { tree, wizard, openScope, picker: picker.id ?? tree?.rootId, pickerSearch: picker.search, pickerModule: picker.moduleId,
      pick, pickRoot, selected, busy, moving: !!moves.current, move, error, dirty, refresh, locateCopy, apply, add, show, renameGroup, removeGroup, empty }
  }
  return { tree, connect }
}

export function signalUnsaved(id: string) {
  const row = document.querySelector<HTMLElement>('[data-canvas-id="' + id + '"]')
  const bar = document.querySelector<HTMLElement>('.ab-savebar')
  row?.animate?.([0, -6, 6, -4, 4, 0].map(x => ({ transform: 'translateX(' + x + 'px)' })), 320)
  for (const target of [row, bar])
    target?.animate?.([{ outline: '2px solid var(--acc)' }, { outline: '2px solid transparent' }], 1000)
}
