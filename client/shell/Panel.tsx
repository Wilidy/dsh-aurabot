import { exclusivePlayback } from '../core/ui/media-playback.ts'
import { CompanionStatus } from '../tabs/overview/Activity.tsx'
import { platformSearch } from '../core/canvas.ts'
import { useGroups } from '../core/use-groups.ts'
import { Feedback } from '../core/ui/Feedback.tsx'
import { createFeedback } from '../core/ui/feedback-channel.ts'
import { personaBindingRoute, personaEditorId, marketSection, visibleRoute } from '../core/console-view.ts'
import React from '../core/ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { CanvasArtwork } from '../core/ui/CanvasArtwork.tsx'
import { ThemeScene } from '../core/ui/ThemeScene.tsx'
import { ThemeArtwork } from '../core/ui/ThemeArtwork.tsx'
import { IconButton } from '../affectui/IconButton.tsx'
import { isPanelTabChange } from '../core/plugin-tabs.ts'
import { rememberPageCoverage } from '../core/ui/page-surfaces.ts'
import { listenForScrollEdges } from '../core/ui/scroll-edges.ts'
import { rememberTrigger, revealPage } from '../core/ui/panel-motion.ts'
import { playMotion } from '../core/ui/interaction.ts'
import { SaveBar } from '../core/ui/SaveBar.tsx'
import { describeChanges } from '../core/ui/change-summary.ts'
import { activeAccent, appearanceScale } from '../tabs/system/theme-state.ts'
import { askDialog } from '../core/ui/dialog.ts'
import { useState, useEffect, useRef, Fragment } from '../core/ui/react.ts'
import { WelcomeAppearance } from './WelcomeAppearance.tsx'
import { checkV1BeforeConnection, WelcomeMigration } from './WelcomeMigration.tsx'
import { V1ImportProgress, rememberV1Job, savedV1Job } from './V1ImportProgress.tsx'
import { LayoutTour, tourSection, useGuideReady } from './LayoutTour.tsx'
import { RuntimeStatus } from './runtime-status.ts'
import { pluginTab, instanceTab, NavBar } from '../core/nav.ts'
import { Btn, Switch, useStyle } from '../core/ui/ui.ts'
import { AdapterGuide } from '../tabs/bots/client.ts'
import { usePanelData } from './use-panel-data.ts'
import { usePanelPreferences } from './use-panel-preferences.ts'
import { usePanelEdits } from './use-panel-edits.ts'
import { createPluginActions } from './plugin-actions.ts'
import { resolvePanelPage } from './panel-pages.ts'
import { createPanelSidebar } from './PanelSidebar.tsx'
import { ScopeDialog } from '../tabs/system/ScopeDialog.tsx'
import { PluginAlerts, PanelLayout, ViewTitle, renderPanelStartup } from './PanelLayout.tsx'
import { OneBotPreparation } from './OneBotPreparation.tsx'
import { PanelContent } from './PanelContent.tsx'

function AurabotPage() {
  const [transition, setTransition] = useState(null)
  const [commandReturnTab, setCommandReturnTab] = useState('')
  const startingAdapter = transition?.enabled && transition.kind === 'adapter' ? transition.id : ''
  useStyle()
  const [guide, setGuide] = useState('auto')
  const [overviewMode, setOverviewMode] = useState('ambient')
  const [overviewVisit, setOverviewVisit] = useState(0)
  const modeExit = useRef(null)
  const toggleOverviewMode = () => {
    if (modeExit.current) {
      modeExit.current.reverse()
      return
    }
    const apply = () => setOverviewMode(mode => mode === 'dashboard' ? 'ambient' : 'dashboard')
    const exit = playMotion(document.querySelector?.<HTMLElement>('#aurabot-content > .ab-view'), [
      { opacity: 0, transform: 'translateY(-10px) scale(.975)' }
    ], { duration: 155, fill: 'forwards', easing: 'ease-in' })
    if (!exit) return apply()
    modeExit.current = exit
    void exit.finished.then(() => {
      if (modeExit.current !== exit) return
      if (exit.playbackRate > 0) apply()
      else {
        modeExit.current = null
        exit.cancel()
      }
    }, () => {})
  }
  const lastMode = useRef(overviewMode)
  const [tab, setTab] = useState(() => {
    try {
      return visibleRoute(
        new URLSearchParams(location.search).get('aurabotTab') ||
        localStorage.getItem('aurabot.tab') ||
        'overview'
      )
    } catch (e) {
      return 'overview'
    }
  })
  const activeTab = useRef(tab)
  const personaId = personaEditorId(tab)
  const [feedback] = useState(createFeedback)
  const toast = feedback.toast
  const [startFailure, setStartFailure] = useState(
    null as null | {
      modId: string
      instance?: string
      message: string
      missingKeys: string[]
    },
  )
  const data = usePanelData(tab, toast)
  const { st, draft, boot, ready, configRevRef, dirtyRef, draftBaseRef } = data
  const preferences = usePanelPreferences(boot)
  const { appearance, changeAppearance, schemeKey, schemeDark, extension, extensionCss, extraThemes, aliases, rename } = preferences
  const navigating = useRef(false)
  const focusAfterNavigation = useRef('')
  const localTab = useRef('')
  const [adapterChatTab, setAdapterChatTab] = useState('')
  React.useLayoutEffect(() => {
    const target = focusAfterNavigation.current
    focusAfterNavigation.current = ''
    setStartFailure(null)

    const switchingMode = lastMode.current !== overviewMode
    lastMode.current = overviewMode
    const content = document.getElementById?.('aurabot-content')
    const local = localTab.current === tab && !switchingMode
    localTab.current = ''
    if (content && !local) content.scrollTop = 0
    if (target) document.getElementById(target)?.focus({ preventScroll: local })
    if (local) return
    if (guide === 'tour' || !content?.querySelector) return
    const end = revealPage(content, switchingMode)
    return () => {
      modeExit.current?.cancel()
      modeExit.current = null
      end?.()
    }
  }, [tab, overviewMode])
  const routeIndex = useRef(window.history?.state?.aurabotRoute?.index ?? 0)
  const manageEntry = useRef(tab === 'commands' ? 'commands' : undefined)
  const confirmLeave = async () => {
    if (navigating.current) return false
    if (savingRef.current && dirtyRef.current) return false
    if (dirtyRef.current) {
      navigating.current = true
      try {
        const choice = await askDialog({
          title: pageTitle + '有未保存的更改',
          message: [...pageEdits.labels(), configDirty && describeChanges(
            draftBaseRef.current,
            draft,
            mods,
            (id) => navTabs.find((t) => t.id === pluginTab(id))?.navLabel,
          )].filter(Boolean).join('\n'),
          accept: '保存并离开',
          discard: '撤销并离开',
        })
        if (choice.action === 'cancel') return false
        if (choice.action === 'accept' && !(await save())) return false
        if (choice.action === 'discard') discardDraft()
      } finally {
        navigating.current = false
      }
    }
    return true
  }
  const go = async (id, focusId = '', fromHistory = false) => {
    id = visibleRoute(id)
    if (id.startsWith('new-bot:')) {
      canvas.pickRoot(platformSearch)
      return false
    }
    const dashboard = id === 'overview' && focusId === 'dashboard'
    const visitOverview = () => {
      modeExit.current?.cancel()
      modeExit.current = null
      setOverviewMode(dashboard ? 'dashboard' : 'ambient')
      setOverviewVisit(n => n + 1)
    }
    if (id === tab) {
      if (id === 'overview') visitOverview()
      if (focusId === 'ab-adapter-chat') setAdapterChatTab(id)
      return true
    }
    const returningToDeck = !fromHistory && id === 'character' && !!personaId
    if (returningToDeck && window.history?.state?.aurabotRoute?.from === 'character') {
      history.back()
      return true
    }
    if (!(await confirmLeave())) return false
    if (id === 'manage' || id === 'commands') {
      manageEntry.current =
        id === 'commands' || tab.startsWith('cmd:')
          ? 'commands'
          : focusId === 'ab-manage-tools' || tab.startsWith('tool-debug:manage:')
            ? 'complete'
            : tab.startsWith('tool-debug:') ? 'tools' : undefined
    }
    if (id === 'overview') visitOverview()
    focusAfterNavigation.current = dashboard ? '' : focusId
    setAdapterChatTab(focusId === 'ab-adapter-chat' ? id : '')
    if (!fromHistory && window.history) {
      const url = new URL(location.href)
      url.searchParams.set('aurabotTab', id)
      url.searchParams.delete('aurabotAccess')
      if (returningToDeck) history.replaceState(history.state, '', url)
      else history.pushState(
        {
          ...history.state,
          aurabotRoute: { index: ++routeIndex.current, from: tab },
        },
        '',
        url,
      )
    }
    localTab.current = isPanelTabChange(tab, id, st?.modules || [], folderTree) ? id : ''
    if (!localTab.current && guide !== 'tour') rememberPageCoverage(document.getElementById?.('aurabot-content'))
    activeTab.current = id
    setTab(id)
    try {
      localStorage.setItem('aurabot.tab', personaEditorId(id) ? 'character' : id)
    } catch {}
    return true
  }
  const popRoute = useRef(null)
  popRoute.current = async (event) => {
    const destination = event.state?.aurabotRoute
    if (!destination) return
    const target = new URL(location.href).searchParams.get('aurabotTab')
    if (!target) return
    if (await go(target, '', true)) routeIndex.current = destination.index
    else if (routeIndex.current !== destination.index)
      history.go(routeIndex.current - destination.index)
  }
  useEffect(() => {
    if (!window.history) return
    const url = new URL(location.href)
    url.searchParams.set('aurabotTab', tab === 'commands' ? 'manage' : tab)
    history.replaceState(
      {
        ...history.state,
        aurabotRoute: history.state?.aurabotRoute || { index: 0 },
      },
      '',
      url,
    )
    const handlePop = (event) => {
      void popRoute.current(event)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [])

  const edits = usePanelEdits(data, toast)
  const {
    spotlight, pageEdits, configDirty, dirty, discardDraft, saveConflict, savedAt, savingPage,
    savingRef, save, quickToggle,
  } = edits
  const guideReady = useGuideReady(ready && guide !== 'closed' &&
    (guide !== 'auto' || !st?.config?.setupGuideDismissed))
  const [reserved, setReserved] = useState(null)
  const [migrationChecked, setMigrationChecked] = useState(false)
  const [tourStep, setTourStep] = useState(0)
  const [importId, setImportId] = useState(savedV1Job)

  const commandEditName = String(tab).startsWith('cmd:') ? tab.slice(4) : ''
  const debugRoute = /^tool-debug:(overview|manage):([^:]+):(.+)$/.exec(String(tab))
  const section = marketSection(tab)
  const navTabId = commandEditName || tab === 'commands' || debugRoute ? 'manage'
    : tab === 'ext:outbound-filter' ? 'security'
    : section ? 'market'
    : personaId || tab === personaBindingRoute ? 'character' : tab

  const [instanceList, setInstanceList] = useState('')
  const { tree: folderTree, connect: connectGroups } = useGroups(ready, configRevRef.current, boot?.navigationRevision)
  const panel = useRef(null)
  const loaded = !!(ready && st && draft)
  useEffect(() => {
    if (loaded && panel.current) return exclusivePlayback(panel.current)
  }, [loaded])
  React.useLayoutEffect(() => {
    if (loaded && guide !== 'tour') return listenForScrollEdges(document.getElementById?.('aurabot-content'))
  }, [loaded, tab, overviewMode, guide])
  if (!ready || !st || !draft) {
    return renderPanelStartup({ data, preferences, navTabId, go, feedback })
  }

  const actions = createPluginActions({ data, edits, toast, go, setGuide, setStartFailure, setTransition })
  const { reloadAccounts, closeGuide } = actions
  const page = resolvePanelPage({
    data, folderTree, tab, navTabId, personaId, commandEditName, debugRoute, startFailure, aliases, overviewMode,
  })
  const {
    cfg, rows, mods, pageId, navTabs, selected, pageTitle, featuredPage, ambient, showCrumbTitle, group,
  } = page
  const sidebar = createPanelSidebar({
    data, edits, page, actions, activeTab, folderTree, connectGroups, instanceList, setInstanceList,
    setReserved, transition, toast, go, rename,
  })
  const {
    canvas, pathRows, sidebarTabs, copyConfiguration, removeConfiguration, renderTabMark,
  } = sidebar
  const enteringGuide = guideReady && (guide === 'appearance' || (guide === 'auto' && !cfg.setupGuideDismissed))
  const beforeConnect = !!reserved && checkV1BeforeConnection(st.connections, migrationChecked || !!importId)
  const checkMigration = beforeConnect || (enteringGuide && !migrationChecked && !importId)
  const showAppearance = enteringGuide && !checkMigration
  const finishGuide = (add = false) => {
    void closeGuide(false)
    if (add) canvas.pickRoot(platformSearch)
  }
  const openLayoutTour = () => {
    setMigrationChecked(false)
    setTourStep(0)
    setGuide('appearance')
  }
  const trackImport = id => {
    rememberV1Job(id)
    setImportId(id)
  }
  const showTour = guideReady && guide === 'tour'
  const tourConnect = showTour && tourSection(tourStep) === 'connect'
  const toggleRuntime = (v: boolean) => {
    if (dirtyRef.current) return toast('请先保存或撤销当前更改', 'err')
    return quickToggle('enabled', v)
  }
  return (
    <div
      ref={panel}
      className="ab-root"
      onClickCapture={rememberTrigger}
      data-theme-mark={preferences.brand.icon ? '' : undefined}
      data-theme-trim={extension?.trim ? '' : undefined}
      data-theme-picker={pageId === 'appearance' || showAppearance ? '' : undefined}
      data-scheme={schemeKey}
      data-oa-dark={schemeDark ? "" : undefined}
      data-accent={extension?.trim ? undefined : activeAccent(appearance.accent, schemeKey)}
      data-font={appearance.font ?? 'maple'}
      style={{ '--ab-scale': appearanceScale(appearance.fontSize, appearance.font) } as React.CSSProperties}
      data-saved={savedAt && !dirty ? '' : undefined}
      data-ambient-glow={appearance.ambientGlow === false ? 'off' : 'on'}
    >
      <div className="window-light" aria-hidden>
        {schemeKey.startsWith('default-')
          ? <CanvasArtwork accent={activeAccent(appearance.accent, schemeKey)} dark={schemeKey === 'default-dark'} />
          : extension?.scene
            ? <ThemeScene scene={extension.scene} idleScene={appearance.ambientGlow === false ? undefined : extension.idleScene} />
            : <ThemeArtwork artwork={extension?.artwork} />}
      </div>
      {extensionCss && <style>{extensionCss}</style>}
      {edits.preparation && (
        <OneBotPreparation task={edits.preparation} close={edits.closePreparation} setSt={data.setSt} toast={toast} />
      )}
      {checkMigration && (
        <WelcomeMigration
          visible
          connecting={beforeConnect}
          onStarted={trackImport}
          next={() => setMigrationChecked(true)}
          refresh={reloadAccounts}
        />
      )}
      {showAppearance && (
        <WelcomeAppearance
          appearance={appearance}
          changeAppearance={changeAppearance}
          extraThemes={extraThemes}
          next={() => setGuide('tour')}
          close={() => finishGuide()}
        />
      )}
      {showTour && (
        <LayoutTour
          step={tourStep}
          page={tab}
          setStep={async (next) => {
            if (tourSection(next) === 'entries' && !(await go('overview'))) return
            if (tourSection(next) === 'connect' && !(await go('messages'))) return
            setTourStep(next)
          }}
          close={() => finishGuide()}
          finish={() => finishGuide()}
        />
      )}
      {importId && <V1ImportProgress key={importId} id={importId} toast={toast} refresh={reloadAccounts}
        done={() => { setMigrationChecked(true); trackImport('') }} />}
      {reserved && !beforeConnect && (
        <AdapterGuide key={reserved.id} reserved={reserved} st={st} toast={toast}
          createSlot={async () => {
            const result = await canvas.apply({ type: 'instance', groupId: reserved.groupId, moduleId: reserved.moduleId })
            return result?.instances?.find(row => row.id === result.created)
          }}
          reloadAccounts={reloadAccounts} close={(completed, configure, slot = reserved) => {
            setReserved(null)
            canvas.refresh()
            if (completed) void go(instanceTab(slot), configure ? 'ab-adapter-chat' : '')
          }} />
      )}
      {canvas.wizard && <ScopeDialog st={st} canvas={canvas} />}
      <PanelLayout
        saveBar={dirty && <SaveBar save={save} discard={discardDraft} busy={savingPage} />}
        preview={showTour && !tourConnect}
        navigation={
          <NavBar
            brand={preferences.brand}
            tour={showTour ? tourSection(tourStep) : null}
            canvas={canvas}
            tabs={sidebarTabs}
            route={navTabId}
            overviewMode={overviewMode}
            cur={selected}
            go={go}
            mods={mods}
            rename={rename}
            runtimeStatus={<RuntimeStatus rows={rows} />}
            remove={removeConfiguration}
            add={copyConfiguration}
            mark={renderTabMark}
          />
        }
      >
        <div className="ab-topbar" data-featured={featuredPage || undefined}>
          {ambient && <CompanionStatus st={st} go={go} add={canvas.pickRoot} />}
          {featuredPage ? (!ambient && <h2><ViewTitle text={pageId === 'overview' ? '运行概览' : pageTitle} /></h2>) : <nav className="ab-crumbs" aria-label="位置">
            {pathRows?.length ? <span className="ab-canvas-path">
              {pathRows.map(row => <Button variant="plain" key={row.id} type="button" onClick={() => canvas.show(row.id)}>{row.label}</Button>)}
            </span> : group && <span>{group.label}</span>}
            {group && showCrumbTitle && <span aria-hidden>›</span>}

            <b aria-current="page" className={showCrumbTitle ? undefined : 'v2-sr'}>
              {pageTitle}
            </b>
          </nav>}
          <div className="ab-spacer" />
          {pageId === "overview" && <div className="ab-topbar-controls">
            {!ambient && (
              <Fragment>
                <label className="ab-switch-row">
                  <span>机器人总开关</span>
                  <Switch
                    label="机器人总开关"
                    title={cfg.enabled ? '停用机器人' : '启用机器人'}
                    on={cfg.enabled}
                    onChange={toggleRuntime}
                  />
                </label>
              </Fragment>
            )}
            <IconButton variant="secondary"
              className="ab-topbar-mode-btn"
              label={ambient ? '切换到运行概览仪表盘' : '切换到聚焦陪伴视图'}
              onClick={toggleOverviewMode}
              icon={
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-mode={overviewMode}>
                <g className="ab-mode-grid">
                  {[4, 13.5].map(y => [4, 13.5].map(x =>
                    <rect key={x + ':' + y} x={x} y={y} width="6.5" height="6.5" rx="1.8" />))}
                </g>
                <g className="ab-mode-room">
                  <rect x="3.5" y="5" width="17" height="14" rx="3" />
                  <path d="M8.5 14.5h7" />
                </g>
              </svg>}
            />
          </div>}
        </div>
        {saveConflict ? (
          <div className="ab-note err" role="alert">
            {saveConflict}
            <Btn small onClick={discardDraft}>
              读取最新设置
            </Btn>
          </div>
        ) : null}
        <PanelContent {...{
          initialMarketSection: section,
          personaBindings: tab === personaBindingRoute,
          data, preferences, edits, page, actions, sidebar, toast, go, confirmLeave, debugRoute,
          commandEditName, commandReturnTab, setCommandReturnTab, manageEntry, adapterChatTab, startingAdapter,
          tourConnect, finishGuide, openLayoutTour, overviewMode, overviewVisit,
        }} />
      </PanelLayout>
      <Feedback channel={feedback}><PluginAlerts modules={st.modules} go={go} /></Feedback>
      {spotlight ? (
        <div
          key={spotlight.seq}
          className="ab-field-spotlight"
          aria-hidden="true"
          style={
            {
              '--spot-x': spotlight.x + 'px',
              '--spot-y': spotlight.y + 'px',
              '--spot-rx': spotlight.rx + 'px',
              '--spot-ry': spotlight.ry + 'px',
            } as React.CSSProperties
          }
        />
      ) : null}
    </div>
  )
}

export { AurabotPage }
