import { groupView, isPlatformAdapter } from './canvas.ts'
import { hoverRowEvents, placeRowLight } from './ui/panel-motion.ts'
import { GroupPicker, InstanceList } from './GroupPicker.tsx'
import { GLOBAL_LINK } from './group-order.ts'
import { type ReactNode } from 'react'
import { icon as overviewIcon } from '../../packages/app/client.ts'
import { icon as databaseIcon } from '../../packages/modules/database/client.ts'
import { icon as chatIcon } from '../../packages/modules/chat/client.ts'
import { settingsIcon } from '../../packages/app/client.ts'
import { icon as logIcon } from '../../packages/modules/logger/client.ts'
import { navigationBrand } from '../tabs/system/theme-state.ts'
import { BrandMark } from './ui/brand-mark.ts'
import { ordered } from './nav-order.ts'
import { MoreApps } from './nav-more.ts'
import { useNavOrdering } from './nav-drag.ts'
import React, { useState, useEffect, useRef } from './ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { useNavMenu } from './nav-menu.ts'
import { navIcon } from './ui/icons.ts'
import {
  pluginTab, instanceTab, pagePlugin, internalFeatures, footer, settingsGroupOfTab,
} from './nav-tabs.ts'
import { NavDrawer } from './NavDrawer.tsx'
import { NavPalette } from './NavPalette.tsx'

const readFolded = (): string[] => {
  const defaults = ['canvas-root']
  try {
    const saved = JSON.parse(localStorage.getItem('aurabot.nav-folded') || 'null')
    return Array.isArray(saved) ? saved : defaults
  } catch {
    return defaults
  }
}

function revealNavEntry(scroll: HTMLElement, row: HTMLElement) {
  if (!row?.offsetHeight || !scroll?.clientHeight) return false
  const target = row.getBoundingClientRect()
  const body = row.closest<HTMLElement>('.v2-group-body')

  if (body && (body.inert || target.bottom > body.getBoundingClientRect().bottom + 1)) return false
  const bounds = scroll.getBoundingClientRect()
  const gap = Math.min(16, Math.max(0, scroll.clientHeight - row.offsetHeight))
  if (target.top < bounds.top) scroll.scrollTop -= Math.ceil(bounds.top - target.top) + gap
  else if (target.bottom > bounds.bottom)
    scroll.scrollTop += Math.ceil(target.bottom - bounds.bottom) + gap
  return true
}

function NavBranch({ open, children }: { open: boolean; children: ReactNode }) {
  return <div className="v2-group-body ab-nav-branch" data-open={open || undefined} inert={!open || undefined}>
    {children}
  </div>
}

export function NavBar({
  brand = navigationBrand('default-light', 'ocean'),
  tour,
  tabs,
  cur,
  go,
  mark,
  runtimeStatus = null,
  mods = [],
  canvas,
  rename,
  add,
  remove,
}: any) {
  const root = useRef(null),
    drawer = useRef(null),
    palette = useRef(null),
    search = useRef(null)
  const [query, setQuery] = useState(''),
    [folded, setFolded] = useState(readFolded)
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width:640px)').matches)
  const [context, setContext] = useState('')
  const [openDrawer, setDrawer] = useState(false)
  React.useLayoutEffect(() => {
    if (!tour) return
    const showMenu = ['global', 'footer'].includes(tour)
    if (!narrow) return
    if (showMenu) {
      drawer.current?.show()
      setDrawer(true)
    } else drawer.current?.close()
    return () => drawer.current?.close()
  }, [tour, narrow])
  useEffect(() => {
    const media = window.matchMedia('(max-width:640px)')
    const update = () => {
      setNarrow(media.matches)
      drawer.current?.close()
      setDrawer(false)
    }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const toggle = (id) =>
    setFolded((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      try {
        localStorage.setItem('aurabot.nav-folded', JSON.stringify(next))
      } catch {}
      return next
    })
  const openGroup = (id) =>
    setFolded((prev) => {
      if (!prev.includes(id)) return prev
      const next = prev.filter((x) => x !== id)
      try {
        localStorage.setItem('aurabot.nav-folded', JSON.stringify(next))
      } catch {}
      return next
    })
  const select = (t) => {
    go(t.id)
    drawer.current?.close()
    palette.current?.close()
    setQuery('')
    setContext('')
  }
  const byModule = React.useMemo(() => new Map<string, any>(mods.map(m => [m.id, m])), [mods])
  const plugin = (t) => {
    const mod = byModule.get(t.ext || t.page?.moduleId || pagePlugin(t.id))
    return (
      mod && {
        ...mod,
        instance: t.instance,
        tab: t.ext ? t.id : pluginTab(mod.id),
      }
    )
  }
  const menu = useNavMenu({ select, rename, add, remove, canvas })
  const byId = new Map<string, any>(tabs.map((t) => [t.id, t] as const))
  const tree = canvas?.tree
  const mapped = new Map<string, any>(tree?.instances.map(row => [instanceTab(row), row]) || [])
  const pages = tabs.filter((t) => t.page && t.id !== 'page:/sandbox').map((t) => t.id)
  const primaryWorkbench = ['overview', 'global']
  const moreWorkbench = ['messages', 'database', ...pages]
  const workbench = [...primaryWorkbench, ...moreWorkbench, 'logs'].filter((id) => byId.has(id))
  const defaults: Record<string, string[]> = { workbench, 控制台: [] }
  const managementTabs: string[] = []
  const rootTabs = new Set<string>()
  for (const t of tabs) {
    if (t.id === 'bots' || defaults.workbench.includes(t.id) || footer.includes(t.id)) continue
    const entry = mapped.get(t.id)
    if (entry) {
      if (entry.groupId === tree.rootId) rootTabs.add(t.id)
      continue
    }
    const group = settingsGroupOfTab(t)
    if (t.ext || (group !== '控制台' && group !== '插件管理')) rootTabs.add(t.id)
    else if (group === '插件管理') managementTabs.push(t.id)
    else defaults['控制台'].push(t.id)
  }
  defaults['控制台'].push(...managementTabs, 'canvas-root')
  const sorting = useNavOrdering(root, defaults, canvas, openGroup)
  const { index } = sorting
  const arrange = (scope) => ordered(sorting.order, scope, defaults[scope])

  const activeConfig = cur.id === 'global' || cur.id.startsWith('folder:') || mapped.has(cur.id) || rootTabs.has(cur.id)
  React.useLayoutEffect(() => {
    if (activeConfig) openGroup('canvas-root')
    const id = canvas?.selected || mapped.get(cur.id)?.id
    if (id && index) for (const parent of index.ancestors(id)) openGroup(parent)
  }, [cur.id, activeConfig, tree?.revision])
  const openPalette = () => {
    setQuery('')
    setPaletteIndex(0)
    palette.current?.showModal()
    search.current?.focus()
  }
  useEffect(() => {
    if (tour) return
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        e.stopImmediatePropagation()
        openPalette()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [tour])
  const [paletteIndex, setPaletteIndex] = useState(0)
  const revealPending = useRef(false)
  React.useLayoutEffect(() => {
    revealPending.current = (!narrow || openDrawer) && !tour
  }, [cur.id, activeConfig, tree?.revision, narrow, openDrawer, tour])
  React.useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const scroll = el.querySelector('.v2-nav-scroll')
    const update = () => {
      if (!scroll) return
      const active = scroll.querySelector('[data-active-more]') || scroll.querySelector('[aria-current=page]')
      if (active && revealPending.current && revealNavEntry(scroll, active)) revealPending.current = false
      const row = active?.closest('.v2-group-head, .canvas-entries .v2-item') || active
      placeRowLight(scroll, row?.offsetHeight && !row.closest('[inert]') ? row : null, 'v2-indicator')
      const foot = el.querySelector('.v2-foot-actions')
      if (foot) placeRowLight(foot, foot.querySelector('[aria-current=page]'), 'v2-indicator')
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (scroll) observer.observe(scroll)
    el.querySelectorAll('[aria-current=page]').forEach((button) => observer.observe(button))
    el.querySelectorAll('.v2-group,.ab-nav-branch').forEach((group) => observer.observe(group))
    return () => observer.disconnect()
  }, [cur.id, activeConfig, tree?.revision, narrow, folded, openDrawer, sorting.order, tabs, tour])
  const icons = {
    overview: '◉',
    'page:/webqq': '◍',
    logs: '≡',
    appearance: '◐',
    about: 'ⓘ',
    内置插件: '☷',
    插件: '◇',
    服务: '☁',
    平台: '▣',
    控制台: '⌘',
  }
  const workbenchIcons = {
    manage: 'M9 3h6l.5 3 2 1L20 6l2 5-2 2v2l1 2-4 4-3-2h-4l-3 2-4-4 1-3v-2L2 10l2-4 3 1 2-1zM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
    connect: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
    access: 'M4 4h16v16H4zM7 8h10M7 12h10M7 16h6',
    security: 'M12 2l9 4v6q0 7-9 10-9-3-9-10V6zM9 12l2 2 4-4',
    backup: 'M3 6a9 4 0 1 0 18 0 9 4 0 1 0-18 0v12a9 4 0 1 0 18 0V6M3 12a9 4 0 1 0 18 0',
    market: 'M4 7h5V5a2.5 2.5 0 0 1 5 0v2h4v5h1.5a2.5 2.5 0 0 1 0 5H18v4H4v-5h1.5a2.5 2.5 0 0 0 0-5H4z',
    modules: 'M12 2v13m-5-5 5 5 5-5M3 15v5h18v-5',
    appearance: 'M12 2a10 10 0 0 0 0 20c4 0 1-4 2-6s8 1 8-5c0-5-5-9-10-9ZM7 10a1 1 0 1 0 0 .1M12 7a1 1 0 1 0 0 .1M17 10a1 1 0 1 0 0 .1',
    about: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5.5M12 7.6v.1',
    overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    global: settingsIcon,
    group: chatIcon,
    logs: logIcon,
    messages: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2zM7 9h10M7 13h6',
    database: databaseIcon,
  }
  const isEntry = (id) =>
    Boolean(byId.get(id)?.page) || ['messages', 'database', 'logs'].includes(id)
  const grip = (
    <span className="v2-grip" aria-hidden>
      <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor">
        {[3, 9, 15].map(y => <g key={y}><circle cx="3" cy={y} r="1.45" /><circle cx="9" cy={y} r="1.45" /></g>)}
      </svg>
    </span>
  )
  const item = (id, scope?) => {
    const t = byId.get(id) as any
    if (!t) return null
    const m = plugin(t),
      label = t.navLabel || t.label,
      community = m?.community || (!m?.builtin && m?.id?.includes('/'))
    const path = t.page?.icon?.startsWith('M')
      ? t.page.icon
      : m?.sidebarIcon || workbenchIcons[id] || (!icons[id] && overviewIcon)
    const row = mapped.get(id)
    const binding = id === 'global' && tree ? sorting.bindings('canvas', GLOBAL_LINK) : row ? sorting.bindings('canvas', row.id)
      : scope ? sorting.bindings(scope, id) : {}
    return (
      <div
        key={id}
        className="v2-item"
        {...binding}
        data-canvas-list={row || id === 'global' ? scope : undefined}
      >
        <Button variant="plain"
          type="button"
          data-tab={id}
          aria-label={label}
          aria-current={cur.id === id ? 'page' : undefined}
          onContextMenu={menu.contextMenu(id === 'global' && tree ? { ...t, folder: tree.groups.find(g => g.id === tree.rootId) } :
            t, m, Boolean(t.page))}
          onClick={() => select(t)}
        >
          {(isEntry(id) || (!row && id !== 'global' && !rootTabs.has(id))) && (
            <span className="v2-symbol" aria-hidden>
              {path ? (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <path d={path} />
                </svg>
              ) : (
                icons[id]
              )}
            </span>
          )}
          <span className="v2-label v2-nav-name"><span>{t.compactAccount || label}</span></span>
          {t.accountOrder && <small className="v2-instance-index" aria-hidden="true">#{t.accountOrder}</small>}
          {m?.localDevelopment ? (
            <small className="v2-community v2-local-dev" role="img" aria-label="本地开发" data-hint="本地开发">开发</small>
          ) : community && <small className="v2-community">社区</small>}
          {!isEntry(id) && mark(t)}
        </Button>
        {scope && cur.id === id && grip}
      </div>
    )
  }
  const folder = (group, depth: number, paused: boolean) => {
    const key = group.id
    const open = !folded.includes(key)
    const suspended = paused || !group.enabled
    const children = index.children.get(key)
    const binding = sorting.bindings('canvas', key)
    const after = binding['data-insert'] === 'after'
    return (
      <section key={key} className="v2-group v2-folder" data-folder={key}
        data-insert={after ? 'after' : undefined} data-deep={depth >= 2 || undefined}
        data-paused={suspended || undefined} style={{ paddingLeft: depth && depth < 3 ? 9 : 0 }}>
        <div className="v2-group-head" {...binding} data-canvas-list={group.parentId}
          data-insert={after ? undefined : binding['data-insert']}>
          <Button variant="plain" type="button" className="v2-folder-toggle" data-nosort aria-expanded={open}
            title={open ? '折叠分组' : '展开分组'}
            aria-label={(open ? '折叠 ' : '展开 ') + group.label}
            onClick={() => toggle(key)}>
            {navIcon('M9 5l7 7-7 7')}
          </Button>
          <Button variant="plain" type="button" className="v2-folder-link" data-tab={'folder:' + key}
            aria-current={cur.id === 'folder:' + key ? 'page' : undefined}
            onContextMenu={menu.contextMenu({ id: 'folder:' + key, folder: group }, null)}
            onClick={() => select({ id: 'folder:' + key })}>
            <span className="v2-symbol" aria-hidden>{navIcon('M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z')}</span>
            <b className="v2-label" data-overflow-label="">{group.label}</b>
            {suspended && <i className="ab-dot v2-status" data-status="off"
              aria-label={group.enabled ? '上级分组已停用' : '分组已停用'} role="img"
              data-hint={group.enabled ? '上级分组已停用' : '分组已停用'} />}
          </Button>
        </div>
        <NavBranch open={open}><div className="v2-folder-body">
          {children.map(row => {
            if ('parentId' in row) return folder(row, depth + 1, suspended)
            const tab = instanceTab(row)
            if (internalFeatures.has(row.moduleId)) return null
            if (byId.has(tab)) return item(tab, key)
            return null
          })}
        </div></NavBranch>
      </section>
    )
  }
  const orderedApps = arrange('workbench')
  const topWorkbenchIds = ['overview', 'messages'].filter(id => byId.has(id))
  const rootOpen = !folded.includes('canvas-root')
  const consoleItems = arrange('控制台')
  const moreItems = orderedApps.filter((id) => id !== 'messages' && moreWorkbench.includes(id))
  const moreIconPath =
    'M4 5.5A1.5 1.5 0 0 1 5.5 4h4A1.5 1.5 0 0 1 11 5.5v4A1.5 1.5 0 0 1 9.5 11h-4A1.5 1.5 0 0 1 4 9.5zM13 5.5A1.5 1.5 0 0 1 14.5 4h4A1.5 1.5 0 0 1 20 5.5v4a1.5 1.5 0 0 1-1.5 1.5h-4A1.5 1.5 0 0 1 13 9.5zM4 14.5A1.5 1.5 0 0 1 5.5 13h4a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 9.5 20h-4A1.5 1.5 0 0 1 4 18.5zM13 14.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5z'
  const resetMenu = (scope) =>
    context === scope && (
      <Button variant="plain"
        type="button"
        data-nosort
        className="v2-reset"
        onClick={() => {
          sorting.reset(scope)
          setContext('')
        }}
      >
        恢复本组默认顺序
      </Button>
    )
  const toggleContext = (e, scope) => {
    e.preventDefault()
    setContext(context === scope ? '' : scope)
  }
  const contents = (
    <nav
      className="v2-nav"
      aria-label="功能导航"
      ref={root}
      data-dragging={sorting.drag ? '' : undefined}
      data-invalid={sorting.drag?.valid === false || undefined}
    >
      <header>
        <Button variant="plain"
          type="button"
          className="v2-brand-btn"
          title="将导航滚动到顶部"
          aria-label="将导航滚动到顶部"
          onClick={() => {
            revealPending.current = false
            root.current?.querySelector('.v2-nav-scroll')?.scrollTo({ top: 0, behavior: 'smooth' })
          }}
        >
          <BrandMark brand={brand} size={34} />
        </Button>
        <b>
          {brand.name}
          <small>{brand.subtitle}</small>
        </b>
        {narrow && (
          <Button variant="plain" type="button" className="v2-close-nav" aria-label="关闭导航"
            onClick={() => drawer.current?.close()}>
            {navIcon('M6 6l12 12M18 6L6 18')}
          </Button>
        )}
      </header>
      <Button variant="plain"
        type="button"
        className="v2-search"
        title="查找功能（Ctrl K）"
        aria-label="查找功能"
        onClick={openPalette}
      >
        {navIcon('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8')}
        <span>查找页面或插件</span>
        <kbd>Ctrl K</kbd>
      </Button>
      <div className="v2-nav-scroll" {...hoverRowEvents}>
        <i className="ab-hover-track" aria-hidden="true" />
        <i className="v2-indicator" aria-hidden="true" />
        <section data-region="workbench">
          <h3 className="v2-sr" onContextMenu={(e) => toggleContext(e, 'workbench')}>工作台</h3>
          {resetMenu('workbench')}
          {topWorkbenchIds.map((id) => item(id, 'workbench'))}
          {moreItems.length === 1 ? item(moreItems[0]) : moreItems.length > 1 && (
            <MoreApps
              label="更多"
              icon={navIcon(moreIconPath)}
              active={moreItems.includes(cur.id)}
              route={cur.id}
            >
              {moreItems.map((id) => item(id))}
            </MoreApps>
          )}
          {item('logs')}
        </section>
        <section data-region="settings">
          <hr onContextMenu={(e) => toggleContext(e, '控制台')} />
          {resetMenu('控制台')}
          {consoleItems.map(id => id !== 'canvas-root' ? item(id, '控制台') : (
            <React.Fragment key={id}>
              <div className="v2-item canvas-root-link" {...sorting.bindings('控制台', id)}>
                <Button variant="plain" type="button" aria-expanded={rootOpen} title={rootOpen ? '折叠插件配置' : '展开插件配置'}
                  onClick={() => toggle(id)}>
                  <span className="v2-symbol" aria-hidden>{navIcon('M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M3 9h18 M8 9v11')}</span>
                  <span className="v2-label">插件配置</span>
                  <span className="ab-branch-chevron" data-nosort="" aria-hidden>{navIcon('M6 9l6 6 6-6')}</span>
                </Button>
              </div>
              <NavBranch open={rootOpen}><div className="canvas-entries">
                {!tree && item('global')}
                {tree && index.children.get(tree.rootId).map(row => {
                  if (row.id === GLOBAL_LINK) return item('global', tree.rootId)
                  if ('parentId' in row) return folder(row, 0, false)
                  const tab = instanceTab(row)
                  return rootTabs.has(tab) ? item(tab, tree.rootId) : null
                })}
                {[...rootTabs].filter(tab => !mapped.has(tab)).map(tab => item(tab))}
              </div></NavBranch>
            </React.Fragment>
          ))}
        </section>
      </div>
      <footer>
        <div className="v2-foot-actions" {...hoverRowEvents}>
          <i className="ab-hover-track" aria-hidden="true" />
          <i className="v2-indicator" aria-hidden="true" />
          {item('appearance')}
          {item('about')}
        </div>
      </footer>
      {runtimeStatus}
    </nav>
  )
  return (
    <React.Fragment>
      {tree && canvas.instanceList && <InstanceList canvas={canvas} select={select} tabOf={instanceTab} />}
      {tree && canvas.picker && <GroupPicker canvas={canvas} mods={mods}
        onAdded={async (group, row) => {
          openGroup(group)
          if (!row) return
          drawer.current?.close()
          const added = mods.find(m => m.id === row.moduleId)
          if (isPlatformAdapter(added) &&
              !groupView(tree, group).frozen && canvas.connect) {
            canvas.connect(row)
            return
          }
          await go(instanceTab(row))
        }} />}
      <NavDrawer brand={brand} narrow={narrow} tour={tour} drawer={drawer} setDrawer={setDrawer} menu={menu} contents={contents} />
      <span className="v2-sr" aria-live="polite">
        {sorting.announcement}
      </span>
      <NavPalette
        tabs={tabs} tree={tree} plugin={plugin} select={select} sorting={sorting}
        palette={palette} search={search} query={query} setQuery={setQuery}
        paletteIndex={paletteIndex} setPaletteIndex={setPaletteIndex}
      />
    </React.Fragment>
  )
}

export {
  TABS, TAB_MODS, pluginTab, instanceTab, pluginSettingsTab, pagePlugin, pluginEnabled, togglePlugin,
  modOn, NAV_GROUPS, navGroupById, internalFeatures, navGroupOf, settingsGroupOfTab, navOrder, NAV_ALIAS,
} from './nav-tabs.ts'
export { ModOff, TabBoundary, PanelBoundary } from './PanelBoundaries.tsx'
