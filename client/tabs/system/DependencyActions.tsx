import React, { useRef, useState } from '../../core/ui/react.ts'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { askSidebarName, confirmRemoval } from '../../core/ui/dialog.ts'
import { displayNameKey } from '../../core/canvas.ts'
import { Btn, Switch } from '../../core/ui/ui.ts'
import { post } from '../../core/api/api.ts'

export function canUninstallPlugin(m) {
  return m.hasUser && !m.locked && !m.localDevelopment && !(m.builtin && m.kind === 'adapter')
}

export function DependencyActions({ mod, label, canvas, rename, removeConfiguration, close, reload, toast, go }) {
  const ref = useRef(null)
  const [busy, setBusy] = useState(false)
  const controls = canvas.pluginActions(mod)
  const locked = mod.locked && !mod.instance
  const disabled = busy || canvas.busy
  React.useLayoutEffect(() => {
    ref.current?.showModal()
  }, [])
  const run = async (action, leave = false) => {
    if (disabled) return
    setBusy(true)
    if (leave) {
      ref.current?.close()
      close()
    }
    try {
      await action()
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  const editName = async () => {
    const value = await askSidebarName(label)
    if (value !== null) rename(displayNameKey(mod, mod.id), value || null)
  }
  const openFolder = async () => {
    const result = await post('/modules/open?id=' + encodeURIComponent(mod.id))
    if (result.ok === false) throw Error(result.message)
    toast(result.message || '已打开插件文件夹', 'ok')
  }
  const uninstall = async () => {
    const purge = await confirmRemoval(mod.name,
      mod.builtin ? '移除本地副本后会使用内置版本。' : '将卸载整个插件，所有配置实例都会受影响。')
    if (purge === null) return
    const result = await post(mod.community ? '/modules/community/remove' : '/modules/remove', { id: mod.id, purge })
    if (!result.ok) throw Error(result.message)
    await reload()
    await go('modules')
    toast(result.message || '插件已卸载', 'ok')
  }
  return (
    <DialogSurface elementRef={ref} className="ab-dialog ab-dependency-actions" aria-label={label + '操作'} onClose={close}>
      <header className="ab-flex">
        <h3>{label}</h3>
        <Btn small onClick={close}>关闭</Btn>
      </header>
      <div className="ab-flex">
        <span>{controls.on ? '已启用' : '已停用'}</span>
        <Switch on={controls.on} disabled={disabled || locked} title={controls.on ? '停用插件' : '启用插件'}
          onChange={() => run(controls.toggle)} />
      </div>
      <Btn disabled={disabled} onClick={() => run(openFolder)}>打开文件夹</Btn>
      <Btn disabled={disabled || locked || !controls.running || !controls.row}
        onClick={() => run(controls.reload)}>重载插件</Btn>
      <Btn disabled={disabled} onClick={() => run(editName, true)}>重命名插件</Btn>
      <Btn kind="danger" disabled={disabled || locked || !controls.row}
        onClick={() => run(() => removeConfiguration(mod), true)}>删除配置</Btn>
      <Btn kind="danger" disabled={disabled || !canUninstallPlugin(mod)}
        title={mod.localDevelopment ? '开发目录中的源码不支持卸载' : mod.builtin && !mod.hasUser ? '内置插件不可卸载' : undefined}
        onClick={() => run(uninstall, true)}>{mod.builtin && mod.hasUser ? '卸载副本' : '卸载插件'}</Btn>
    </DialogSurface>
  )
}
