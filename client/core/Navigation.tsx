import { LocalDevelopmentBadge } from './ui/LocalDevelopmentBadge.tsx'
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
import { navSections, readFolded, saveFolded, sectionForTab } from './nav-sections.ts'
import { ordered } from './nav-order.ts'
import { MoreApps } from './nav-more.ts'
import { useNavOrdering } from './nav-drag.ts'
import React, { useState, useEffect, useRef } from './ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { useNavMenu } from './nav-menu.ts'
import { navIcon } from './ui/icons.ts'
import { pluginTab, instanceTab, pagePlugin, internalFeatures, footer } from './nav-tabs.ts'
import { sidebarTarget } from './plugin-tabs.ts'
import { NavDrawer } from './NavDrawer.tsx'
import { NavPalette } from './NavPalette.tsx'

function revealNavEntry(scroll: HTMLElement, row: HTMLElement) {
  if (!row?.offsetHeight || !scroll?.clientHeight || row.closest('[inert]')) return false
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
  route = cur.id,
  overviewMode = 'ambient',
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
  const returningToTop = useRef(false)
  const [showReturn, setShowReturn] = useState(false)
  const syncBrand = (scroll: HTMLElement) => {
    const scrolled = scroll.scrollTop > 1
    if (!scrolled) returningToTop.current = false
    const next = scrolled && !returningToTop.current
    if (next !== showReturn) setShowReturn(next)
  }
  const interruptReturn = () => {
    if (!returningToTop.current) return
    returningToTop.current = false
    const scroll = root.current?.querySelector('.v2-nav-scroll')
    if (scroll) syncBrand(scroll)
  }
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
    setFolded(prev => saveFolded(prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  const openGroup = (id) =>
    setFolded(prev => prev.includes(id) ? saveFolded(prev.filter(x => x !== id)) : prev)
  const select = (t) => {
    interruptReturn()
    if (t.id === cur.id) revealSection()
    if (t.addPlugin) canvas.pickRoot(t.addPlugin, t.addPlugin)
    else go(t.id)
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
  const topWorkbenchIds = ['overview', 'messages', 'market'].filter(id => byId.has(id))
  const workbench = [...topWorkbenchIds, 'logs', ...pages, 'global'].filter(id => byId.has(id))
  const defaults: Record<string, string[]> = { workbench, sections: [] }
  for (const { id, tabs } of navSections) {
    defaults[id] = tabs.filter(tab => byId.has(tab))
    if (id === 'canvas-root' || defaults[id].length) defaults.sections.push(id)
  }
  const rootTabs = new Set<string>()
  for (const t of tabs) {
    if (['bots', 'modules'].includes(t.id) || workbench.includes(t.id) || footer.includes(t.id) || sectionForTab(t.id)) continue
    const entry = mapped.get(t.id)
    if (!entry || entry.groupId === tree.rootId) rootTabs.add(t.id)
  }
  const sorting = useNavOrdering(root, defaults, canvas, openGroup)
  const { index } = sorting
  const arrange = (scope) => ordered(sorting.order, scope, defaults[scope])

  const activeSection = sectionForTab(cur.id)?.id ||
    (cur.id === 'global' || cur.id.startsWith('folder:') || mapped.has(cur.id) || rootTabs.has(cur.id) ? 'canvas-root' : '')
  const [lastRoute, setLastRoute] = useState(route)
  const revealSection = () => {
    if (!activeSection) return
    const id = canvas?.selected || mapped.get(cur.id)?.id
    const parents = activeSection === 'canvas-root' && id && index ? index.ancestors(id) : []
    setFolded(prev => {
      const next = prev.filter(key => key !== activeSection && !parents.includes(key))
      return next.length === prev.length ? prev : saveFolded(next)
    })
  }
  React.useLayoutEffect(() => {
    if (route === lastRoute) return
    revealSection()
    if (activeSection !== 'canvas-root' || index || cur.id === 'global') setLastRoute(route)
  }, [route, lastRoute, cur.id, activeSection, tree?.revision])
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
    returningToTop.current = false
    const scroll = root.current?.querySelector('.v2-nav-scroll')
    if (scroll) syncBrand(scroll)
    revealPending.current = (!narrow || openDrawer) && !tour
  }, [cur.id, activeSection, tree?.revision, narrow, openDrawer, tour])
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
  }, [cur.id, activeSection, tree?.revision, narrow, folded, openDrawer, sorting.order, tabs, tour])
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
    backup: 'M3 4v6h6M3.4 10a9 9 0 1 1 .8 6M12 7v5l3 2',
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
    Boolean(byId.get(id)?.page) || ['messages', 'market', 'database', 'logs'].includes(id)
  const grip = (
    <span className="v2-grip" aria-hidden>
      <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor">
        {[3, 9, 15].map(y => <g key={y}><circle cx="3" cy={y} r="1.45" /><circle cx="9" cy={y} r="1.45" /></g>)}
      </svg>
    </span>
  )
  const collapse = route === 'overview' && overviewMode === 'dashboard'
  const action = collapse ? '收起运行概览详情' : '打开运行概览'
  const homeLabel = showReturn ? '返回顶部，再点一次' + action : action
  const onBrand = () => {
    revealPending.current = false
    const scroll = root.current?.querySelector('.v2-nav-scroll')
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    // 只有侧栏需要回顶时才分两步。动画期间再点也能直接切换概览。
    if (!(scroll?.scrollTop > 1) || returningToTop.current) {
      if (cur.id === 'overview') document.getElementById?.('aurabot-content')?.scrollTo?.({ top: 0, behavior })
      void go('overview', collapse ? '' : 'dashboard')
      drawer.current?.close()
      return
    }
    returningToTop.current = true
    setShowReturn(false)
    scroll.scrollTo({ top: 0, behavior })
    document.getElementById?.('aurabot-content')?.scrollTo?.({ top: 0, behavior })
  }
  const item = (id, scope?) => {
    const t = sidebarTarget(byId.get(id), cur)
    if (!t) return null
    const m = plugin(t),
      label = t.pluginTabs?.title || t.navLabel || t.label,
      community = m?.community || (!m?.builtin && m?.id?.includes('/'))
    const path = t.page?.icon?.startsWith('M')
      ? t.page.icon
      : m?.sidebarIcon || workbenchIcons[id] || (!icons[id] && overviewIcon)
    const row = sectionForTab(id) ? undefined : mapped.get(id)
    const binding = id === 'global' && tree ? sorting.bindings('canvas', GLOBAL_LINK) : row ? sorting.bindings('canvas', row.id)
      : scope && t.id === id ? sorting.bindings(scope, id) : {}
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
          aria-current={cur.id === t.id ? 'page' : undefined}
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
            <LocalDevelopmentBadge />
          ) : community && <small className="v2-community">社区</small>}
          {!isEntry(id) && mark(t)}
        </Button>
        {scope && cur.id === t.id && (row || t.id === id) && grip}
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
            <b className="v2-label v2-nav-name" data-overflow-label=""><span>{group.label}</span></b>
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
            if (byId.has(tab) && !sectionForTab(tab)) return item(tab, key)
            return null
          })}
        </div></NavBranch>
      </section>
    )
  }
  const sections = arrange('sections').map(id => navSections.find(section => section.id === id)!)
  const moreItems = arrange('workbench').filter(id => pages.includes(id))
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
          title={homeLabel}
          aria-label={homeLabel}
          onClick={onBrand}
        >
          <BrandMark brand={brand} size={34} />
        </Button>
        <b>
          <button type="button" className="v2-brand-title" onClick={onBrand} data-hint={homeLabel}>
            {brand.name}
            <small>{brand.subtitle}</small>
          </button>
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
      <div className="v2-nav-scroll" {...hoverRowEvents}
        onWheel={interruptReturn} onPointerDown={interruptReturn} onKeyDown={interruptReturn}
        onScroll={event => {
          hoverRowEvents.onScroll(event)
          syncBrand(event.currentTarget)
        }}>
        <i className="ab-hover-track" aria-hidden="true" />
        <i className="v2-indicator" aria-hidden="true" />
        <section data-region="workbench">
          <h3 className="v2-sr" onContextMenu={(e) => toggleContext(e, 'workbench')}>工作台</h3>
          {resetMenu('workbench')}
          {topWorkbenchIds.map((id) => item(id, 'workbench'))}
          {item('logs')}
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
        </section>
        <section data-region="settings">
          <hr onContextMenu={(e) => toggleContext(e, 'sections')} />
          {resetMenu('sections')}
          {sections.map(({ id, label, icon }) => {
            const open = !folded.includes(id)
            const plugins = id === 'canvas-root'
            const children = arrange(id)
            const hint = children.map(tab => byId.get(tab).navLabel || byId.get(tab).label).join('、')
            return <React.Fragment key={id}>
              <div className={plugins ? 'v2-item canvas-root-link' : 'v2-item'} data-nav-section={id}
                {...sorting.bindings('sections', id)}>
                <Button variant="plain" type="button" aria-expanded={open}
                  title={open ? '折叠' + label : hint || '展开' + label} onClick={() => toggle(id)}>
                  <span className="v2-symbol" aria-hidden>{navIcon(icon)}</span>
                  <span className="v2-label v2-nav-name"><span>{label}</span></span>
                  <span className="ab-branch-chevron" data-nosort="" aria-hidden>{navIcon('M6 9l6 6 6-6')}</span>
                </Button>
              </div>
              <NavBranch open={open}><div className={plugins ? 'canvas-entries' : 'canvas-entries nav-section-entries'}>
                {plugins ? <>
                  {!tree && item('global')}
                  {tree && index.children.get(tree.rootId).map(row => {
                    if (row.id === GLOBAL_LINK) return item('global', tree.rootId)
                    if ('parentId' in row) return folder(row, 0, false)
                    const tab = instanceTab(row)
                    return rootTabs.has(tab) ? item(tab, tree.rootId) : null
                  })}
                  {[...rootTabs].filter(tab => !mapped.has(tab)).map(tab => item(tab))}
                </> : children.map(tab => item(tab, id))}
              </div></NavBranch>
            </React.Fragment>
          })}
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
          tabs={tabs} tree={tree} mods={mods} plugin={plugin} select={select} sorting={sorting}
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
