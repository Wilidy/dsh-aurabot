import { isLocalSandboxPage, pluginPageUrl } from './ui/page-url.ts'
import { askSidebarName } from './ui/dialog.ts'
import { moveMenuFocus } from './ui/menu-focus.ts'
import { creationActions, displayNameKey } from './canvas.ts'
import React, { useRef, useState } from './ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'

export function useNavMenu({ select, rename, add, remove, canvas }) {
  const [menu, setMenu] = useState(null)
  const popup = useRef(null)
  const close = () => setMenu(null)
  React.useLayoutEffect(() => {
    if (menu && !menu.anchor.isConnected) close()
  })
  React.useLayoutEffect(() => {
    if (!menu) return
    const node = popup.current
    const position = () => {
      node.style.left = Math.max(6, Math.min(innerWidth - node.offsetWidth - 6, menu.x)) + 'px'
      node.style.top = Math.max(6, Math.min(innerHeight - node.offsetHeight - 6, menu.y)) + 'px'
    }
    position()
    node.querySelector('button:enabled')?.focus({ preventScroll: true })
    const outside = (e) => {
      if (!node.contains(e.target)) close()
    }
    const navigate = (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault()
        close()
        menu.anchor.focus({ preventScroll: true })
        return
      }
      moveMenuFocus(e, node)
    }
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', navigate, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', navigate, true)
    }
  }, [menu])

  const contextMenu = (tab, plugin, rail = false) => (e) => {
    e.preventDefault()
    if (e.currentTarget.closest('[data-lifted]')) return
    const anchor = e.currentTarget
    const rect = anchor.getBoundingClientRect()
    setMenu({ tab, plugin, rail, x: e.clientX || rect.left, y: e.clientY || rect.bottom, anchor })
  }
  function action(text, run, disabled = false, destructive = false) {
    return (
      <Button variant="plain"
        key={text}
        disabled={disabled}
        data-destructive={destructive || undefined}
        type="button"
        role="menuitem"
        onClick={() => {
          close()
          menu.anchor.focus({ preventScroll: true })
          run()
        }}
      >
        {text}
      </Button>
    )
  }
  const renameId = menu && displayNameKey(menu.tab, menu.rail ? undefined : menu.plugin?.id)
  const renameButton = menu && action(menu.plugin && !menu.rail ? '重命名插件' : '重命名入口', async () => {
    const name = menu.tab.navLabel || menu.tab.label || menu.plugin?.name || '控制台'
    const value = await askSidebarName(name)
    if (value !== null) rename(renameId, value || null)
  })
  const folder = menu?.tab.folder
  const controls = menu?.plugin && canvas?.pluginActions(menu.plugin)
  const id = folder?.id
  const busy = !!canvas?.busy
  const groupMenu = folder && [
    ...(folder.parentId ? [
      action(folder.enabled ? '停用分组' : '启用分组',
        () => canvas.apply({ type: 'update', id, enabled: !folder.enabled }), busy),
      action('重载分组', () => canvas.apply({ type: 'reload', id }), busy || !!menu.anchor.closest('[data-paused]')),
      action('重命名分组', () => canvas.renameGroup(folder), busy),
      action('复制分组', () => canvas.apply({ type: 'copy', id }), busy),
    ] : []),
    ...creationActions(canvas, id).map(item => action(item.label, item.run, busy)),
    folder.parentId && action('删除分组', () => canvas.removeGroup(folder), busy || !canvas.empty(id), true),
  ]
  const content = menu && (
    <div
      ref={popup}
      className="ab-nav-menu"
      role="menu"
      aria-label="页面操作"
      onContextMenu={e => e.preventDefault()}
    >
      {folder ? groupMenu : menu.rail
        ? [
            renameButton,
            action('在新标签页中打开', () => {
              const consoleTab = !menu.tab.page || isLocalSandboxPage(menu.tab.page)
              const url = new URL(
                consoleTab ? location.href : pluginPageUrl(menu.tab.page.url),
                location.href,
              )
              if (consoleTab) url.searchParams.set('aurabotTab', menu.tab.id)
              if (['http:', 'https:'].includes(url.protocol))
                window.open(url.href, '_blank', 'noopener,noreferrer')
            }),
            menu.plugin
              ? action('跳转到插件配置项', () => select({ id: menu.plugin.tab }))
              : !menu.tab.page && action('打开全局设置', () => select({ id: 'global' })),
          ]
        : [
            controls?.row && (!menu.plugin.locked || menu.plugin.instance) &&
              action(controls.on ? '停用插件' : '启用插件', controls.toggle, busy),
            controls?.row && controls.running && !menu.plugin.locked && action('重载配置', controls.reload, busy),
            renameButton,
            controls?.row && menu.plugin.reusable && action('复制配置', () => add(menu.plugin), busy),
            controls?.row && menu.plugin.reusable && action('管理多份配置', controls.manage),
            controls?.row && !menu.plugin.locked &&
              action(menu.plugin.kind === 'adapter' ? '删除此适配器' : '删除此配置', () => remove(menu.plugin), busy, true),
          ]}
    </div>
  )
  return { contextMenu, content, close }
}
