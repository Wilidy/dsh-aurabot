import { LocalApi } from '../tabs/system/local/Panel.tsx'
import { CompanionStatus } from '../tabs/overview/Activity.tsx'
import { Groups, GroupActions } from '../tabs/global/Groups.tsx'
import { groupView, platformSearch, displayNameKey } from '../core/canvas.ts'
import { useGroups } from '../core/use-groups.ts'
import { moduleFailures } from './module-failures.ts'
import { Feedback, FeedbackItem } from '../core/ui/Feedback.tsx'
import { PointerLight } from '../core/ui/PointerLight.tsx'
import { createFeedback } from '../core/ui/feedback-channel.ts'
import { AdapterRangeCard } from '../tabs/system/AdapterRangeCard.tsx'
import { AdapterChatCard } from '../tabs/system/AdapterChatCard.tsx'
import { consoleState, visibleRoute } from '../core/console-view.ts'
import React from '../core/ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { isLocalSandboxPage } from '../core/ui/page-url.ts'
import { logPages } from '../../packages/modules/logger/web/client.ts'
import { canonicalizeConfig, settingsEqual } from '../core/ui/settings-equal.ts'
import { CanvasArtwork } from '../core/ui/CanvasArtwork.tsx'
import { ThemeArtwork } from '../core/ui/ThemeArtwork.tsx'
import { themes as builtInThemes } from '../../src/core/config/themes.ts'
import { TextReveal } from '../affectui/TextReveal.tsx'
import { IconButton } from '../affectui/IconButton.tsx'
import { listenForDialogs, rememberTrigger, revealPage } from '../core/ui/panel-motion.ts'
import { playMotion } from '../core/ui/interaction.ts'
import { themeVariant, type PluginTheme } from '../../src/core/config/plugin-themes.ts'
import { paletteCss } from '../../src/core/config/appearance-css.ts'
import { SaveBar } from '../core/ui/SaveBar.tsx'
import { PageEdits, usePageEdits } from '../core/ui/page-edits.ts'
import { describeChanges } from '../core/ui/change-summary.ts'
import { pluginChange } from '../core/ui/plugin-draft.ts'
import { internalFeatures } from '../core/nav.ts'
import { activeAccent, appearanceScale, resolvedKey, writeAppearance } from '../tabs/system/theme-state.ts'
import { databasePages } from '../../packages/modules/database/web/client.ts'
import { appearancePages, initialAppearance } from '../tabs/appearance/client.ts'
import { watchServiceHealth } from './service-health.ts'
import { askDialog, confirmAction } from '../core/ui/dialog.ts'
import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from '../core/ui/react.ts'
import { WelcomeAppearance } from './WelcomeAppearance.tsx'
import { WelcomeMigration } from './WelcomeMigration.tsx'
import { openV1 } from './V1Rollback.tsx'
import { LayoutTour, tourSection, useGuideReady } from './LayoutTour.tsx'
import { RuntimeStatus } from './runtime-status.ts'
import { Disclosure } from '../core/ui/Disclosure.tsx'
import { serviceNotice } from '../core/ui/service-notice.ts'
import { databaseContribution } from '../core/ui/database-status.ts'
import { BrandMark } from '../core/ui/brand-mark.ts'
import { PluginControls } from '../core/ui/reset-settings.ts'
import {
  get,
  bustPanelGet,
  clone,
  copySecretFlags,
  maskSecretFields,
  post,
  sharedGet,
  sharedPanelGet,
} from '../core/api/api.ts'
import { copy, getPath, ptrToDots, setPath, timeAgo } from '../core/ui/format.ts'
import {
  pluginEnabled,
  pluginTab,
  instanceTab,
  pagePlugin,
  NAV_GROUPS,
  NavBar,
  TABS,
  TAB_MODS,
  TabBoundary,
  navGroupById,
  navGroupOf,
} from '../core/nav.ts'
import { Btn, FieldDefaults, FieldSaved, Seg, Switch, cx, useStyle } from '../core/ui/ui.ts'
import { chatPages } from '../../packages/modules/chat/web/client.ts'
import { Access, GlobalAccess } from '../tabs/chat/access.ts'
import { autotelicPages } from '../../packages/modules/autotelic/web/client.ts'
import { workspacePages } from '../tabs/workspace/client.ts'
import {
  adapterAccountName,
  adapterLabel,
  adapterNavigation,
  isAccountEnabled,
} from '../core/ui/bot-account.ts'
import { AccountCards, Bots, AdapterGuide } from '../tabs/bots/client.ts'
import { purposePages } from '../../packages/modules/purpose/web/client.ts'
import { memeWikiPages } from '../../packages/modules/meme-wiki/web/client.ts'
import { config as videoConfig } from '../../packages/modules/video/config.ts'
import { rootConfigPage } from '../tabs/system/RootConfigForm.tsx'
import { imagePages } from '../../packages/modules/imagegen/web/client.ts'
import { memoryPages } from '../../packages/modules/memory/web/client.ts'
import { modelPages } from '../../packages/modules/llm/web/client.ts'
import { PluginUsage } from '../tabs/system/plugin-usage.ts'
import { ToolDebug } from '../tabs/manage/ToolDebug.tsx'
import { CommandEditor } from '../tabs/manage/CommandEditor.tsx'
import { ExtPage, Market, Modules } from '../tabs/system/modules.ts'
import {
  imageGenSavedFlags,
  imageGenStartupFields,
  isPluginImageProvider,
} from '../../src/core/config/shape/imagegen.ts'
import { findMissingRequiredFields, pluginInstanceValues } from '../tabs/system/required-fields.ts'
import { PluginPageFrame } from '../tabs/system/page.ts'
import { moodPages } from '../../packages/modules/mood/web/client.ts'
import { browserPages } from '../../packages/modules/browser/web/client.ts'
import { accountServicePreview, rendererGroups } from '../tabs/manage/renderers.ts'
import { About, Manage, Overview } from '../tabs/overview/overview.ts'
import { personaPages } from '../../packages/modules/persona/web/client.ts'
import { stickerPages } from '../../packages/modules/stickers/web/client.ts'
import { songPages } from '../../packages/modules/song/web/client.ts'
import { Backup, Security } from '../tabs/system/system.ts'
import { MessageFeed } from '../tabs/system/MessageFeed.tsx'
import { voicePages } from '../../packages/modules/voice/web/client.ts'

function usePanelSubview(key: string, fallback: string, alternatives: string[]) {
  const [value, setValue] = React.useState(() => {
    try {
      const saved = localStorage.getItem(key)
      return alternatives.includes(saved) ? saved : fallback
    } catch {
      return fallback
    }
  })
  function select(next: string) {
    setValue(next)
    try {
      localStorage.setItem(key, next)
    } catch {}
  }
  return [value, select] as const
}

const nativePages = {
  global: GlobalAccess,
  messages: MessageFeed,
  overview: Overview,
  manage: Manage,
  bots: Bots,
  ...workspacePages,
  ...personaPages,
  access: Access,
  ...chatPages,
  ...modelPages,
  ...voicePages,
  ...stickerPages,
  ...imagePages,
  video: rootConfigPage(videoConfig, '生成视频'),
  local: LocalApi,
  ...purposePages,
  ...memeWikiPages,
  ...autotelicPages,
  ...moodPages,
  ...memoryPages,
  ...songPages,
  ...browserPages,
  security: Security,
  market: Market,
  modules: Modules,
  ...logPages,
  ...databasePages,
  ...appearancePages,
  about: About,
  backup: Backup,
}

function PluginAlerts({ modules, go }) {
  const [failures, setFailures] = useState([] as string[])
  const lastFailures = useRef(new Map<string, string>())
  useEffect(() => {
    if (!modules) return
    const next = moduleFailures(modules)
    const changed = [...next].filter(([key, message]) => lastFailures.current.get(key) !== message)
    lastFailures.current = next
    const active = new Set(next.values())
    if (changed.length) setFailures([...new Set([...changed.map(([, value]) => value), ...active])])
    else setFailures(prev => prev.some(item => !active.has(item)) ? prev.filter(item => active.has(item)) : prev)
  }, [modules])
  return failures.length ? (
    <FeedbackItem kind="err" key={JSON.stringify(failures)} className="ab-plugin-alert" duration={12000}
      close={() => setFailures(current => current === failures ? [] : current)} closeLabel="关闭插件错误提示">
      <Button variant="plain" type="button" onClick={() => { setFailures([]); void go('logs') }}>
        <strong>{failures.length > 1 ? failures.length + ' 个插件或实例报错' : '插件报错'} · 查看日志 ↗</strong>
        {failures.slice(0, 3).map((message, i) => <span key={i} title={message}>{message}</span>)}
      </Button>
    </FeedbackItem>
  ) : null
}

function PanelLayout({ navigation, children, preview = false }) {
  const wrap = useRef(null)
  React.useLayoutEffect(() => listenForDialogs(wrap.current?.closest('.ab-root')), [])
  return (
    <div ref={wrap} className="ab-wrap" inert={preview || undefined}>
      <a
        className="ab-skip-content"
        href="#aurabot-content"
        onClick={(event) => {
          event.preventDefault()
          event.currentTarget.closest('.ab-wrap')?.querySelector('main')?.focus()
        }}
      >
        跳到主要内容
      </a>
      {navigation}
      <main className="ab-content" id="aurabot-content" tabIndex={-1}>
        {children}
      </main>
    </div>
  )
}

function CapabilityNotice({
  title,
  usage,
  names,
  command = false,
  accountServices = false,
  unit = '个工具',
  onSelectCommand,
}: {
  title: string
  usage: string
  names?: string[]
  command?: boolean
  accountServices?: boolean
  unit?: string
  onSelectCommand?: (name: string) => void
}) {
  if (!names?.length) return null
  names = [...new Set(names)]
  const list = (items: string[]) => (
    <ul>
      {items.map((name) => (
        <li key={name}>
          {command && onSelectCommand ? (
            <Button variant="plain"
              type="button"
              className="ab-capability-cmd-btn"
              title={'点击编辑 ' + name + ' 指令设置'}
              onClick={() => onSelectCommand(name)}
            >
              <code>{name}</code>
            </Button>
          ) : (
            <code>{name}</code>
          )}
        </li>
      ))}
    </ul>
  )
  return (
    <section className="ab-note ab-capability-note" aria-label={title}>
      <Disclosure label={<><strong>{title}</strong><span className="ab-muted">{names.length} {command ? '条指令' : unit}</span></>}
        children={() => {
          const shortNames = accountServices ? accountServicePreview(names) : undefined
          return <>
            <span className="ab-muted">{usage}</span>
            {list(shortNames || names)}
            {shortNames && <details><summary>查看完整服务名</summary>{list(names)}</details>}
          </>
        }} />
    </section>
  )
}

function NotRainMeowUsageLink({
  statusKey,
  running,
  toast,
}: {
  statusKey: string
  running: boolean
  toast: any
}) {
  const [webuiUrl, setWebuiUrl] = useState('')
  const [webuiToken, setWebuiToken] = useState('')
  const [starting, setStarting] = useState(false)
  const [resetting, setResetting] = useState(false)
  const load = useCallback(async () => {
    const res = await get('/panel/qq-notrainmeow/status')
    if (res?.ok && res.status) {
      setWebuiUrl(String(res.status.webuiUrl || ''))
      setWebuiToken(String(res.status.webuiToken || ''))
    }
  }, [])
  useEffect(() => {
    if (!running) {
      setWebuiUrl('')
      setWebuiToken('')
      return
    }
    void load()
  }, [load, running, statusKey])
  const resetToken = async () => {
    setResetting(true)
    try {
      const res = await post('/panel/qq-notrainmeow/reset-token', {})
      if (!res?.ok) {
        toast(res?.message || '重置 WebUI token 失败', 'err')
        return
      }
      setWebuiUrl(String(res.webuiUrl || res.status?.webuiUrl || ''))
      setWebuiToken(String(res.webuiToken || res.status?.webuiToken || ''))
      toast('已重置 NotRainMeow WebUI 访问令牌', 'ok')
    } finally {
      setResetting(false)
    }
  }
  const startService = async () => {
    setStarting(true)
    try {
      const res = await post('/panel/qq-notrainmeow/init', {})
      if (!res?.ok) {
        toast(res?.message || '未能启动 NotRainMeow 服务', 'err')
        return
      }
      for (let i = 0; i < 15; i++) {
        const snap = await get('/panel/qq-notrainmeow/status')
        if (snap?.ok && snap.status?.webuiUrl) {
          setWebuiUrl(String(snap.status.webuiUrl))
          setWebuiToken(String(snap.status.webuiToken || ''))
          return
        }
        if (snap?.status?.phase === 'failed') {
          toast(snap.status.error || '启动 NotRainMeow 失败', 'err')
          return
        }
        await new Promise((r) => setTimeout(r, 800))
      }
      await load()
    } finally {
      setStarting(false)
    }
  }
  return (
    <div className="ab-flex" style={{ marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      {!running ? (
        <small className="ab-muted">
          适配器已停用，后台 NotRainMeow
          服务已随生命周期结束；启用后将自动启动并在此显示携带访问令牌的 WebUI 地址。
        </small>
      ) : webuiUrl ? (
        <Fragment>
          <a
            className="ab-btn sm"
            href={webuiUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="自动携带当前访问令牌进入 NotRainMeow 管理台"
          >
            打开 NotRainMeow WebUI ↗
          </a>
          {webuiToken ? (
            <Btn
              small
              kind="ghost"
              onClick={() => copy(webuiToken, toast, '已复制 NotRainMeow 访问令牌')}
            >
              复制访问令牌
            </Btn>
          ) : null}
          <Btn small kind="ghost" disabled={resetting} onClick={() => void resetToken()}>
            {resetting ? '重置中…' : '重置 WebUI token'}
          </Btn>
          <small className="ab-muted">
            <code>{webuiUrl}</code>
          </small>
        </Fragment>
      ) : (
        <Fragment>
          <Btn small disabled={starting} onClick={() => void startService()}>
            {starting ? '正在启动服务…' : '启动并获取 WebUI 链接'}
          </Btn>
          <small className="ab-muted">
            NotRainMeow 服务运行后会在此显示携带访问令牌的 WebUI 跳转地址。
          </small>
        </Fragment>
      )}
    </div>
  )
}

function AurabotPage() {
  const [transition, setTransition] = useState(null)
  const [commandReturnTab, setCommandReturnTab] = useState('')
  const startingAdapter = transition?.enabled && transition.kind === 'adapter' ? transition.id : ''
  const [appearance, setAppearance] = useState(initialAppearance)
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
  useEffect(() => {
    const sync = (e) => {
      if (['aurabot.theme', 'aurabot.mode', 'aurabot.accent', 'aurabot.font', 'aurabot.fontSize', 'aurabot.ambientGlow'].includes(e.key))
        setAppearance(initialAppearance())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  const changeAppearance = (next) => {
    setAppearance(next)
    try {
      writeAppearance(localStorage, next)
    } catch {}
  }
  const [snapshot, setSt] = useState(null)
  const st = useMemo(() => consoleState(snapshot), [snapshot])
  const [err, setErr] = useState('')
  const [draft, setDraft] = useState(null)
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
  useEffect(() => {
    let live = true
    let timer
    const checkReset = async () => {
      const original = sessionStorage.getItem('aurabot.reset-boot')
      if (original) {
        try {
          const result = await get('/data/reset')
          if (!live) return
          if (result.resetError) {
            sessionStorage.removeItem('aurabot.reset-boot')
            await askDialog({
              title: '重置未完成',
              message: result.resetError,
              accept: '知道了',
            })
            if (live) location.reload()
            return
          }
          if (result.ok && result.bootId !== original && !result.pending) {
            sessionStorage.removeItem('aurabot.reset-boot')
            const url = new URL(location.href)
            url.searchParams.set('aurabotTab', 'overview')
            localStorage.setItem('aurabot.tab', 'overview')
            location.replace(url)
            return
          }
        } catch {}
      }
      if (live && original) timer = setTimeout(checkReset, 1000)
    }
    window.addEventListener('aurabot:reset', checkReset)
    checkReset()
    return () => {
      live = false
      clearTimeout(timer)
      window.removeEventListener('aurabot:reset', checkReset)
    }
  }, [])

  const [aliases, setAliases] = useState((): Record<string, string> => {
    try {
      const saved = JSON.parse(localStorage.getItem('aurabot.plugin-aliases') || '{}')
      return Object.fromEntries(
        Object.entries(saved).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    } catch {
      return {}
    }
  })
  const rename = (id: string, value: string | null) => {
    setAliases((current) => {
      const next = { ...current }
      if (value === null) delete next[id]
      else next[id] = value.slice(0, 64)
      try {
        localStorage.setItem('aurabot.plugin-aliases', JSON.stringify(next))
      } catch {}
      return next
    })
  }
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
  const [spotlight, setSpotlight] = useState(
    null as null | {
      x: number
      y: number
      rx: number
      ry: number
      seq: number
    },
  )
  const spotlightTimer = useRef(null as ReturnType<typeof setTimeout> | null)
  const spotlightSeq = useRef(0)
  const [voiceView, pickVoiceView] = usePanelSubview('aurabot.voice-view', 'send', [
    'listen',
    'services',
  ])
  const [memoryView, pickMemoryView] = usePanelSubview('aurabot.memory-view', 'person', [
    'chats', 'timeline',
    'entries',
  ])
  const [boot, setBoot] = useState(null)
  const [bootErr, setBootErr] = useState(null)
  const [ready, setReady] = useState(false)
  const [lastSyncAt, setLastSyncAt] = useState(0)
  const dirtyRef = useRef(false)
  const defaultsRef = useRef({})
  const draftBaseRef = useRef(null)
  const [saveConflict, setSaveConflict] = useState('')
  const saveRef = useRef(null)
  const pluginStartRef = useRef(0)

  const reload = useCallback(async () => {
    const r = await sharedPanelGet('/panel/state', {
      timeout: 12000,
      registry: readRegistry.current,
    })
    if (!r || r.ok === false) {
      setErr(r && r.message ? r.message : '读不到插件状态')
      return r
    }
    if (Number(r.startedAt)) pluginStartRef.current = Number(r.startedAt)
    setErr('')
    setSt({ ...r, serverOffset: r.serverTime ? r.serverTime - Date.now() : 0 })
    return r
  }, [])
  const bootRef = useRef(null)
  const schemeKey = resolvedKey(appearance, boot?.themes)
  const followSystem = appearance.mode === 'system' && Boolean(boot?.themes?.[schemeKey]?.alternate)
  const media = useMemo(() => followSystem ? window.matchMedia?.('(prefers-color-scheme: dark)') : null, [followSystem])
  const subscribe = useCallback((notify: () => void) => {
    media?.addEventListener('change', notify)
    return () => media?.removeEventListener('change', notify)
  }, [media])
  const systemDark = React.useSyncExternalStore(subscribe, () => media?.matches ?? false)
  const mode = followSystem ? (systemDark ? 'dark' : 'light') : appearance.mode
  const extraThemes = useMemo(() => {
    const entries = Object.entries<PluginTheme>(boot?.themes ?? {})
    return Object.fromEntries(entries.map(([id, theme]) => {
      const variant = themeVariant(theme, mode)
      return [id, variant === theme ? theme : { ...variant, name: theme.name, order: theme.order, alternate: theme }]
    }))
  }, [boot?.themes, mode])
  const extensionCss = useMemo(() => Object.entries(extraThemes).map(paletteCss).join('\n'), [extraThemes])
  const extension = extraThemes[schemeKey]
  const schemeDark = (extension ?? builtInThemes[schemeKey])?.mode === 'dark'
  const configRevRef = useRef(null)
  const draftSnapRef = useRef(null)
  const backupPreview = useRef({})
  const readRegistry = useRef(new Set())
  const retryRef = useRef(null)

  const loadConfigDraft = useCallback(async () => {
    const r = await sharedPanelGet('/panel/config', {
      timeout: 10000,
      registry: readRegistry.current,
    })
    if (!r || r.ok === false) return r
    defaultsRef.current = r.defaults || {}
    const snap = clone(r.config || {})
    if (r.configRevision != null) configRevRef.current = r.configRevision
    draftSnapRef.current = snap
    setSt((prev) =>
      prev
        ? {
            ...prev,
            config: clone(snap),
            ...(r.modules && { modules: r.modules }),
          }
        : prev,
    )
    setDraft((current) => {
      if (!dirtyRef.current || !current) {
        draftBaseRef.current = clone(snap)
        return clone(snap)
      }
      return current
    })
    return r
  }, [])

  useEffect(() => {
    let stopped = false
    let timer = null
    let delay = 400
    const started = Date.now()
    const clear = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    let accessRetries = 0
    const retryLater = (failure, bootstrapping = false) => {
      const denied = failure.code === 'AUTH'
      if (denied && accessRetries++ >= 2) {
        setBootErr(failure)
        return
      }
      if (!denied && (!bootstrapping || Date.now() - started >= 12000))
        setBootErr(failure)
      timer = setTimeout(attempt, delay)
      delay = Math.min(delay * 2, 4000)
    }
    const attempt = async () => {
      if (stopped) return
      const r = await sharedPanelGet('/panel/bootstrap', {
        timeout: 8000,
        registry: readRegistry.current,
      })
      if (stopped) return
      if (!r || r.ok === false) {
        return retryLater({
          code: r?.code || 'CONNECT',
          message: r?.message || '暂时连不上插件',
        }, true)
      }
      if (r.bootId && /^1\./.test(r.version)) {
        if (!openV1(r)) setBootErr({ code: 'STALE', message: 'V1 已启动，请强制刷新以加载旧版界面。' })
        return
      }
      bootRef.current = r
      setBoot(r)
      const [sr, cr] = await Promise.all([reload(), loadConfigDraft()])
      if (stopped) return
      if (!sr || sr.ok === false || !cr || cr.ok === false) {
        const failed = cr?.code === 'AUTH' || (sr && sr.ok !== false) ? cr : sr
        return retryLater({
          code: failed?.code || (!sr || sr.ok === false ? 'STATE' : 'CONFIG'),
          message: failed?.message,
        })
      }
      setBootErr(null)
      setReady(true)
    }
    retryRef.current = () => {
      clear()
      setBootErr(null)
      accessRetries = 0
      delay = 400
      attempt()
    }
    attempt()
    return () => {
      stopped = true
      clear()
      retryRef.current = null
    }
  }, [])

  useEffect(
    () => () => {
      for (const ctl of readRegistry.current) {
        try {
          ctl.abort()
        } catch (e) {}
      }
      readRegistry.current.clear()
    },
    [],
  )

  const refreshPulse = useRef(null as (() => void) | null)
  useEffect(() => {
    if (!ready) return undefined
    let stopped = false
    let timer = null
    let failures = 0
    const mountedAt = Date.now()
    const clear = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    const schedule = (ms) => {
      if (!stopped) {
        clear()
        timer = setTimeout(tick, ms)
      }
    }
    const tick = async () => {
      if (stopped) return
      if (document.visibilityState === 'hidden') return
      const r = await sharedPanelGet('/panel/pulse', {
        registry: readRegistry.current,
      })
      if (stopped) return
      if (!r || r.ok === false) {
        failures++
        schedule(Math.min(12000 * Math.pow(2, Math.min(failures - 1, 2)), 30000))
        return
      }
      failures = 0
      setLastSyncAt(Date.now())
      const prevBoot = bootRef.current
      if (prevBoot && r.bootId && r.bootId !== prevBoot.bootId) {
        toast(
          '插件刚刚重启过：界面正在切换到新实例，未保存的草稿已保留，请重新核对后再保存。',
          'err',
        )
        setReady(false)
        setBoot(null)
        bootRef.current = null
        if (retryRef.current) retryRef.current()
        return
      }

      if (r.controls) {
        if (bootRef.current) bootRef.current = { ...bootRef.current, controls: r.controls }
        setSt((prev) =>
          prev
            ? {
                ...prev,
                config: {
                  ...prev.config,
                  enabled:
                    r.controls.enabled != null ? Boolean(r.controls.enabled) : prev.config.enabled,
                  debug: r.controls.debug != null ? Boolean(r.controls.debug) : prev.config.debug,
                },
              }
            : prev,
        )
      }
      if (r.connections || r.stats) {
        setSt((prev) => {
          if (!prev) return prev
          return {
            ...prev,
            connections: r.connections ?? prev.connections,
            stats: r.stats ? { ...prev.stats, ...r.stats, errors: prev.stats?.errors ?? r.stats.errors } : prev.stats,
          }
        })
      }

      if (
        r.configRevision != null &&
        configRevRef.current != null &&
        r.configRevision !== configRevRef.current &&
        !dirtyRef.current
      )
        loadConfigDraft()
      else if (r.configRevision != null && configRevRef.current == null)
        configRevRef.current = r.configRevision

      if (
        r.navigationRevision != null &&
        bootRef.current &&
        bootRef.current.navigationRevision != null &&
        r.navigationRevision !== bootRef.current.navigationRevision
      ) {
        sharedPanelGet('/panel/bootstrap', {
          registry: readRegistry.current,
        }).then((b) => {
          if (!stopped && b && b.ok !== false) {
            setBoot(b)
            bootRef.current = b
            void reload()
          }
        })
      }
      schedule(Date.now() - mountedAt < 10000 ? 2000 : 12000)
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        clear()
        return
      }
      clear()
      tick()
    }
    document.addEventListener('visibilitychange', onVis)
    refreshPulse.current = onVis
    tick()
    return () => {
      stopped = true
      refreshPulse.current = null
      clear()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [ready])
  useEffect(() => {
    if (tab === 'overview') refreshPulse.current?.()
  }, [tab])
  useEffect(() => {
    if (ready && st?.config?.enabled) return watchServiceHealth(setSt, setBoot)
  }, [ready, st?.config?.enabled])
  const navigating = useRef(false)
  const focusAfterNavigation = useRef('')
  const [adapterChatTab, setAdapterChatTab] = useState('')
  React.useLayoutEffect(() => {
    const target = focusAfterNavigation.current
    focusAfterNavigation.current = ''
    setStartFailure(null)

    const switchingMode = lastMode.current !== overviewMode
    lastMode.current = overviewMode
    const content = document.getElementById?.('aurabot-content')
    if (content) content.scrollTop = 0
    if (target) document.getElementById(target)?.focus()
    if (guide === 'tour' || !content?.querySelector) return
    const end = revealPage(content, switchingMode)
    return () => {
      modeExit.current?.cancel()
      modeExit.current = null
      end?.()
    }
  }, [tab, overviewMode])
  useEffect(
    () => () => {
      if (spotlightTimer.current) clearTimeout(spotlightTimer.current)
    },
    [],
  )
  const triggerFieldSpotlight = useCallback((fieldKey?: string) => {
    if (!fieldKey || typeof document === 'undefined') return
    const selector = `.ab-row[data-field-key="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(fieldKey) : fieldKey.replace(/"/g, '\\"')}"]`
    const row = document.querySelector(selector) as HTMLElement | null
    if (!row) return
    const rectBefore = row.getBoundingClientRect()
    const inView = rectBefore.top >= 80 && rectBefore.bottom <= window.innerHeight - 40
    if (!inView) row.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const run = () => {
      const rect = row.getBoundingClientRect()
      const x = Math.round(rect.left + rect.width / 2)
      const y = Math.round(rect.top + rect.height / 2)
      const rx = Math.round(Math.max(180, rect.width * 0.58 + 28))
      const ry = Math.round(Math.max(54, rect.height * 0.72 + 24))
      const seq = ++spotlightSeq.current
      row.classList.remove('ab-spotlight-target')
      void row.offsetWidth
      row.classList.add('ab-spotlight-target')
      setSpotlight({ x, y, rx, ry, seq })
      const focusable = row.querySelector('input, textarea, button, select') as HTMLElement | null
      focusable?.focus({ preventScroll: true })
      if (spotlightTimer.current) clearTimeout(spotlightTimer.current)
      spotlightTimer.current = setTimeout(() => {
        row.classList.remove('ab-spotlight-target')
        setSpotlight((current) => (current?.seq === seq ? null : current))
      }, 680)
    }
    setTimeout(run, inView ? 20 : 150)
  }, [])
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
    if (id === 'overview') {
      setOverviewMode('ambient')
      if (id === tab) setOverviewVisit(n => n + 1)
    }
    if (id === tab) {
      if (focusId === 'ab-adapter-chat') setAdapterChatTab(id)
      return true
    }
    if (!(await confirmLeave())) return false
    if (id === 'manage' || id === 'commands') {
      manageEntry.current =
        id === 'commands' || tab.startsWith('cmd:')
          ? 'commands'
          : focusId === 'ab-manage-tools' || tab.startsWith('tool-debug:')
            ? 'tools'
            : undefined
    }
    focusAfterNavigation.current = focusId
    setAdapterChatTab(focusId === 'ab-adapter-chat' ? id : '')
    if (!fromHistory && window.history) {
      const url = new URL(location.href)
      url.searchParams.set('aurabotTab', id)
      url.searchParams.delete('aurabotAccess')
      history.pushState(
        {
          ...history.state,
          aurabotRoute: { index: ++routeIndex.current, from: tab },
        },
        '',
        url,
      )
    }
    setTab(id)
    try {
      localStorage.setItem('aurabot.tab', id)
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

  const pageEdits = usePageEdits()
  const configDirty = useMemo(() => {
    if (!draft || !draftBaseRef.current) return false
    const modules = st?.modules || []
    const defaults = st?.defaults
    const normDraft = canonicalizeConfig(draft, modules, defaults, draftBaseRef.current)
    const normBase = canonicalizeConfig(
      draftBaseRef.current,
      modules,
      defaults,
      draftBaseRef.current,
    )
    return !settingsEqual(normDraft, normBase)
  }, [draft, st?.modules, st?.defaults])
  const dirty = configDirty || pageEdits.dirty
  dirtyRef.current = dirty
  const setD = (d) => setDraft(d)
  const discardDraft = () => {
    if (savingRef.current) return
    pageEdits.discard()
    if (!configDirty) return
    dirtyRef.current = false
    setSaveConflict('')
    if (draftBaseRef.current) setDraft(clone(draftBaseRef.current))
    loadConfigDraft()
  }
  const saveImpl = async (override?) => {
    const { allow, commandAllow, ...rest } = clone(override || draft)

    const baseline = draftBaseRef.current || st.config
    const changed = (a, b) => !settingsEqual(a, b)
    const expected: any = {}
    const body: any = {}
    for (const k of Object.keys(rest)) {
      if (k === 'group' || k === 'memory') continue
      if (changed(rest[k], baseline ? baseline[k] : undefined)) body[k] = rest[k]
    }
    if (changed(rest.inboundAccess, baseline.inboundAccess))
      expected.inboundAccess = baseline.inboundAccess
    if (changed(rest.chatRooms, baseline.chatRooms)) expected.chatRooms = baseline.chatRooms
    if (changed(rest.adapterChat, baseline.adapterChat)) expected.adapterChat = baseline.adapterChat || {}
    if (changed(allow?.groups, baseline.allow?.groups)) {
      body.allow = { groups: allow.groups }
      expected.groups = baseline.allow.groups
    }
    if (changed(rest.group, baseline.group)) {
      body.group = rest.group
      expected.group = baseline.group
    }
    if (changed(rest.memory, baseline.memory)) body.memory = rest.memory
    if (Object.keys(expected).length) body._groupSettingsBase = expected

    const oldPath = st.workspaceDir || baseline.workspaceDir
    let migration
    if ('workspaceDir' in body) {
      body.workspaceDir = String(body.workspaceDir || '').trim()
      if (!body.workspaceDir || !/^(?:[a-z]:[\\/]|\/)/i.test(body.workspaceDir)) {
        toast('请填写工作区的完整路径。', 'err')
        return false
      }
      if (oldPath && oldPath !== body.workspaceDir) {
        const decision = await askDialog({
          title: '检测到工作区变更',
          message: '从 ' + oldPath + ' 切换到 ' + body.workspaceDir + '。迁移会将文件复制到空目录并校验，保留原件。请先结束正在写入文件的任务。',
          accept: '迁移并保存', discard: '只更改路径',
        })
        if (decision.action === 'cancel') return false
        if (decision.action === 'accept') {
          toast('正在复制并校验工作区文件…')
          migration = await post('/workspace/move', { from: oldPath, to: body.workspaceDir })
          if (!migration.ok) {
            toast(migration.message, 'err')
            return false
          }
        }
      }
    }
    const cleanup = async () => {
      if (!migration?.receipt || !migration.count) return
      if (await confirmAction('已复制并校验 ' + migration.count + ' 个文件。是否删除 ' + oldPath + ' 下已迁移的原文件？取消会同时保留两份。', {
        title: '迁移已完成', accept: '删除原文件', destructive: true,
      })) {
        const result = await post('/workspace/move', { receipt: migration.receipt, confirm: true })
        toast(result.message, result.ok ? 'ok' : 'err')
      }
    }
    bustPanelGet('/panel/config')
    const r = await post('/save', body)
    if (r.ok === false) {
      if (typeof r.message === 'string' && r.message.indexOf('连不上插件') === 0) {
        toast('保存结果未知：已重新读取插件当前配置，请核对后再决定是否重试。', 'err')
        await loadConfigDraft()
        return false
      }
      if (r.code === 'missing_required_config') triggerFieldSpotlight(r.missingFields?.[0]?.key)
      if (r.code === 'group_settings_conflict') {
        setSaveConflict(r.message)

        await reload()
      }
      toast(r.message || '保存失败', 'err')
      return false
    }
    setSaveConflict('')
    if (r.bootId === undefined) {
      draftBaseRef.current = clone(r.config)
      dirtyRef.current = false
      setSt({ ...r, serverOffset: r.serverTime ? r.serverTime - Date.now() : 0 })
      setDraft(clone(r.config))
      if (!pageEdits.dirty || override) toast(r.message || '保存好了', 'ok')
      await cleanup()
      return true
    }
    if (bootRef.current && r.bootId && r.bootId !== bootRef.current.bootId) {
      toast('插件刚刚重启过：这次保存是否已生效需要重新核对（未保存的草稿已保留）。', 'err')
      await reload()
      await loadConfigDraft()
      return false
    }

    if (r.configRevision != null) configRevRef.current = r.configRevision
    const snap = clone(r.config || draftSnapRef.current || {})
    const committed = (r.committedPaths || []).map(ptrToDots)

    let savedDraft = maskSecretFields(clone(override || draft))
    if (savedDraft._resetModules) {
      for (const id of savedDraft._resetModules) savedDraft.ext[id] = clone(snap.ext?.[id] || {})
      delete savedDraft._resetModules
    }
    for (const dots of committed) savedDraft = setPath(savedDraft, dots, getPath(snap, dots))
    copySecretFlags(savedDraft, snap)
    maskSecretFields(savedDraft)
    draftBaseRef.current = savedDraft

    setDraft((current) => {
      if (current === draft) return clone(savedDraft)
      const next = clone(current)
      if (
        next._resetModules &&
        JSON.stringify(next._resetModules) === JSON.stringify(draft._resetModules)
      )
        delete next._resetModules
      copySecretFlags(next, snap)
      maskSecretFields(next, draft)
      return next
    })
    dirtyRef.current = false
    setSt((prev) =>
      prev
        ? {
            ...prev,
            config: clone(snap),
            ...(body.workspaceDir && { workspaceDir: body.workspaceDir }),
            ...(r.modules && { modules: r.modules }),
          }
        : prev,
    )
    if (!pageEdits.dirty || override) toast(r.message || '保存好了', 'ok')
    await cleanup()
    return true
  }
  const [savedAt, setSavedAt] = useState(0)
  useEffect(() => {
    if (savedAt) {
      const timer = setTimeout(() => setSavedAt(0), 400)
      return () => clearTimeout(timer)
    }
  }, [savedAt])
  const savingRef = useRef(false)
  const [savingPage, setSavingPage] = useState(false)
  const save = async (override?) => {
    if (savingRef.current) return false
    savingRef.current = true
    setSavingPage(true)
    try {
      if ((override || configDirty || !pageEdits.dirty) && !(await saveImpl(override))) return false
      const ok = !override && pageEdits.dirty ? await pageEdits.save() : true
      if (pageEdits.dirty) {
        dirtyRef.current = !ok || !!override
        if (ok && !override) toast('保存成功', 'ok')
      }
      if (ok) setSavedAt(Date.now())
      return ok
    } catch (error) {
      if (pageEdits.dirty) dirtyRef.current = true
      toast('保存失败：' + (error && error.message ? error.message : error), 'err')
      return false
    } finally {
      savingRef.current = false
      setSavingPage(false)
    }
  }
  saveRef.current = save

  const quickToggle = async (path, v) => {
    if (path === 'enabled' && !v) {
      const res = await askDialog({
        title: '确认关闭机器人总开关吗？',
        message: '将停用全部插件，断开平台账号和首页对话，取消定时任务并停止模型调用。再次开启时会按原配置恢复。',
        accept: '确认关闭',
      })
      if (res.action !== 'accept') return
    }
    await save(
      setPath(dirtyRef.current ? draft : clone(draftBaseRef.current || st.config), path, v),
    )
  }

  useEffect(() => {
    const warn = (event) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    const onKey = (e) => {
      if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirtyRef.current) {
        e.preventDefault()
        saveRef.current && saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])

  const guideReady = useGuideReady(ready && guide !== 'closed' &&
    (guide !== 'auto' || !st?.config?.setupGuideDismissed))
  const [reserved, setReserved] = useState(null)
  const [tourStep, setTourStep] = useState(0)
  const pendingTourAdd = useRef(false)

  const commandEditName = String(tab).startsWith('cmd:') ? tab.slice(4) : ''
  const debugRoute = /^tool-debug:(overview|manage):([^:]+):(.+)$/.exec(String(tab))
  const navTabId = commandEditName || tab === 'commands' || debugRoute ? 'manage'
    : tab

  const [instanceList, setInstanceList] = useState('')
  const { tree: folderTree, connect: connectGroups } = useGroups(ready, configRevRef.current, boot?.navigationRevision)
  if (!ready || !st || !draft) {
    const hintMap = {
      TIMEOUT: '连接插件用时较长，正在重新读取。',
      BOOTSTRAPPING: '插件正在启动：核心还没就绪，会自动重试。',
      CONNECT: bootErr?.message || '暂时连不上插件，请检查 Harness 连接。',
      AUTH: bootErr?.message || '请检查 DSH 会话后重试。',
      STATE: bootErr?.message || '暂时读不到插件状态。',
      CONFIG: bootErr?.message || '暂时读不到插件配置。',
    }
    const hint = bootErr ? hintMap[bootErr.code] || bootErr.message || '暂时连不上插件' : ''
    const canRetry = Boolean(bootErr && retryRef.current)
    const shellTabs = TABS
    const shellCur = shellTabs.find((t) => t.id === navTabId) || shellTabs[0]
    return (
      <div
        className="ab-root"
        data-scheme={schemeKey}
        data-oa-dark={schemeDark ? "" : undefined}
        data-accent={extension?.trim ? undefined : activeAccent(appearance.accent, schemeKey)}
        data-font={appearance.font ?? 'maple'}
        style={{ '--ab-scale': appearanceScale(appearance.fontSize, appearance.font) } as React.CSSProperties}
      >
        {extensionCss && <style>{extensionCss}</style>}
        <PanelLayout
          navigation={<NavBar tabs={shellTabs} cur={shellCur} go={go} mark={() => null} />}
        >
          <section className="ab-boot" aria-label="正在连接">
            <span className="ab-boot-mark" aria-hidden>
              <BrandMark size={84} />
            </span>
            <div>
              <small>{boot && boot.version ? 'AuraBot v' + boot.version : 'AuraBot'}</small>
              <h1>AuraBot</h1>
              <p>
                <i data-state={bootErr ? 'err' : ''} aria-hidden />
                {bootErr?.code === 'AUTH' ? '面板读取失败' : (bootErr ? '还没就绪' : '读取中') + ' · 正在读取面板…'}
              </p>
            </div>
          </section>
          <div className="ab-boot-note">
            {bootErr ? (
              <Fragment>
                <b>{hint}</b>
                <div className="ab-spacer" />
                {canRetry ? (
                  <Btn small kind="primary" onClick={() => retryRef.current && retryRef.current()}>
                    重试
                  </Btn>
                ) : null}
                <span className="ab-muted ab-small">
                  {bootErr.code === 'AUTH'
                    ? '面板沿用 DSH 登录状态，无需单独登录 AuraBot。'
                    : '会自动重试，也可以点「重试」马上再试一次。'}
                </span>
              </Fragment>
            ) : (
              <Fragment>
                <span>大肥鱼正在游过来…</span>
                <i className="ab-spin" />
              </Fragment>
            )}
          </div>
          <div
            className="ab-card"
            style={{
              marginTop: 14,
              padding: '18px 20px',
              display: 'grid',
              gap: 10,
            }}
          >
            <div className="ab-skel" style={{ height: 18, width: '38%' }} />
            <div className="ab-skel" style={{ height: 96 }} />
            <div className="ab-skel" style={{ height: 96 }} />
          </div>
        </PanelLayout>
        <Feedback channel={feedback} />
      </div>
    )
  }
  const cfg = st.config
  const enabledAccounts = (st.connections || []).filter(isAccountEnabled)
  const rows = enabledAccounts
  const online = rows.filter((row) => row.stage === 'connected')
  const conn = online.length > 0
  const status = !cfg.enabled
    ? { cls: '', text: '休息中（总开关关着）' }
    : !conn
      ? { cls: 'err', text: '没有机器人在线' }
      : { cls: 'ok', text: '在线' }
  const onModuleChange = (result) => {
    if (result.modules)
      setSt((current) => ({
        ...current,
        modules: result.modules,
        config: result.config || current.config,
      }))
    if (result.navigation)
      setBoot((current) =>
        current &&
        current.bootId === result.bootId &&
        result.navigation.navigationRevision >= current.navigationRevision
          ? { ...current, ...result.navigation }
          : current,
      )
  }
  const probeService = async (id: string, account?) => {
    const separator = id.indexOf('@', 1)
    const moduleId = separator < 0 ? id : id.slice(0, separator)
    const instanceId = separator < 0 ? undefined : id.slice(separator + 1)
    const mark = (state) =>
      setSt((current) => ({
        ...current,
        modules: current.modules.map((mod) =>
          mod.id !== moduleId
            ? mod
            : instanceId
              ? {
                  ...mod,
                  instances: mod.instances.map((item) =>
                    item.id === instanceId ? { ...item, serviceState: state } : item,
                  ),
                }
              : { ...mod, serviceState: state },
        ),
      }))
    mark('testing')
    try {
      const result = await post('/modules/service-test', { id, account })
      if (result.modules) onModuleChange(result)
      else mark(result.ok ? 'ready' : 'failed')
      toast(result.message, result.ok ? 'ok' : 'err')
    } catch (error) {
      mark('failed')
      toast(error.message || '检测失败', 'err')
    }
  }
  const reloadAccounts = async () => {
    bustPanelGet('/panel/state')
    bustPanelGet('/panel/config')
    await reload()
    await loadConfigDraft()
  }
  const closeGuide = async (completed: boolean) => {
    setGuide('closed')
    if (completed || cfg.setupGuideDismissed) return
    try {
      const result = await post('/save', { setupGuideDismissed: true })
      if (!result.ok) throw new Error(result.message || '未能保存引导状态')
      await reloadAccounts()
    } catch (error) {
      toast(error.message || '未能保存引导状态', 'err')
    }
  }
  const startupMissing = (mod, instance, values, baseline) => {
    if (mod.id === 'imagegen') {
      if (isPluginImageProvider(values.imageGen.provider)) return []
      return findMissingRequiredFields(
        imageGenStartupFields,
        values.imageGen,
        imageGenSavedFlags(values.imageGen, baseline.imageGen),
      )
    }
    const settings = (config) => {
      const ext = config?.ext?.[mod.id] || {}
      return instance ? pluginInstanceValues(mod, ext, instance) : { ...mod.defaults, ...ext }
    }
    return findMissingRequiredFields(mod.settings || [], settings(values), settings(baseline))
  }
  const changePlugin = async (mod, enabled, instance = '') => {
    if (mod?.locked && !instance && !mod.instance && enabled === false)
      throw Error(`${mod.name || mod.id} 是主框架内置核心模块，不允许关闭。`)
    if (savingRef.current) throw Error('配置正在保存，请稍后重试。')
    const targetInstance = instance || mod?.instance || ''
    if (enabled && (mod.id === 'imagegen' || mod.settings?.length)) {
      const baseline = draftBaseRef.current || cfg
      const draftMissing = startupMissing(mod, targetInstance, draft, baseline)
      if (draftMissing.length > 0) {
        const names = draftMissing.map((item) => `「${item.label}」`).join('、')
        const message = `插件启动失败：必填配置项 ${names} 尚未填写，请填写并保存后再启用。`
        setStartFailure({
          modId: mod.id,
          instance: targetInstance,
          message,
          missingKeys: draftMissing.map((item) => item.key),
        })
        toast(message, 'err')
        triggerFieldSpotlight(draftMissing[0].key)
        return null
      }
      const savedMissing = startupMissing(mod, targetInstance, baseline, baseline)
      if (savedMissing.length > 0) {
        const decision = await askDialog({
          title: '保存配置并启用「' + mod.name + '」？',
          message: '必填配置项已填写但尚未保存，需要先保存当前配置后才能启动插件。',
          accept: '保存并启用',
        })
        if (decision.action !== 'accept') return null
        if (!(await save())) return null
      }
    }
    setStartFailure((current) => (current?.modId === mod.id ? null : current))
    savingRef.current = true
    try {
      const change = pluginChange(mod, enabled, draftBaseRef.current || cfg, draft, targetInstance)
      const previous =
        enabled &&
        mod.databaseBackend &&
        mods.find((m) => m.id !== mod.id && m.databaseBackend && m.running)
      if (previous) {
        const decision = await askDialog({
          title: '此服务已由「' + previous.name + '」提供，确定切换？',
          message:
            '将当前数据库的表和数据完整迁入「' +
            mod.name +
            '」，替换目标库原有内容。校验一致后才会停用原驱动。',
          accept: '迁移并切换',
        })
        if (decision.action !== 'accept') return null
      }
      if (enabled && change.hasDraft) {
        const decision = await askDialog({
          title: '启用「' + mod.name + '」？',
          message: '将使用上次保存的配置启动插件。本页草稿会保留，可随时用顶部的「保存设置」提交。',
          accept: '按已保存配置启用',
        })
        if (decision.action !== 'accept') return null
      }
      setTransition({
        id: mod.id,
        instance: targetInstance,
        kind: mod.kind,
        enabled,
      })
      bustPanelGet('/panel/config')
      const result = previous
        ? await post('/modules/switch-database', {
            from: previous.id,
            to: mod.id,
            confirmed: true,
          })
        : await post('/save', change.patch)
      if (!result.ok && result.code === 'missing_required_config') {
        const missing = Array.isArray(result.missingFields) ? result.missingFields : []
        setStartFailure({
          modId: mod.id,
          instance: targetInstance,
          message: result.message || '插件启动失败：存在未填写的必填配置项。',
          missingKeys: missing.map((item) => item.key),
        })
        toast(result.message || '插件启动失败：请先填写必填配置项', 'err')
        if (missing[0]?.key) triggerFieldSpotlight(missing[0].key)
        return null
      }
      if (!result.ok) throw Error(result.message || '未能修改插件状态')
      if (bootRef.current && result.bootId && result.bootId !== bootRef.current.bootId)
        throw Error('控制台已重启，请刷新后核对插件状态。')
      onModuleChange(result)
      const snap = result.config
      if (snap) {
        draftSnapRef.current = snap
        if (result.configRevision != null) configRevRef.current = result.configRevision
        draftBaseRef.current = change.reconcile(draftBaseRef.current || cfg, snap)
        if (previous) draftBaseRef.current.modules[previous.id] = snap.modules[previous.id]
        setDraft((current) => ({
          ...change.reconcile(current, snap),
          ...(previous && {
            modules: {
              ...current.modules,
              [mod.id]: snap.modules[mod.id],
              [previous.id]: snap.modules[previous.id],
            },
          }),
        }))
      }
      const savedModule = result.modules?.find((item) => item.id === mod.id)
      const changed = targetInstance
        ? savedModule?.instances?.find((item) => item.id === targetInstance)
        : savedModule
      if (enabled && changed?.conflictWith) {
        const key = changed.key || changed.id
        const result = await askDialog({
          title: '插件开启失败',
          message: changed.error,
          accept: '配置 ' + key,
          discard: '配置 ' + changed.conflictWith,
        })
        if (result.action === 'accept') go(pluginTab(key))
        if (result.action === 'discard') go(pluginTab(changed.conflictWith))
        throw Error(changed.error)
      }
      return result
    } finally {
      setTransition(null)
      savingRef.current = false
    }
  }
  const props = {
    st,
    boot,
    extraThemes,
    probeService,
    changePlugin,
    onModuleChange,
    draft,
    setDraft: setD,
    toast,
    reload,
    go,
    save,
    voiceView,
    setVoiceView: pickVoiceView,
    memoryView,
    setMemoryView: pickMemoryView,
  }

  const mods = st.modules || []

  const hasBuiltinPage = (id) =>
    TABS.some((t) => t.id === id) || Object.values(TAB_MODS).some((ids) => ids.includes(id))

  const hasUi = (m) =>
    !hasBuiltinPage(m.id) && (m.panel || (m.hasUser && m.settings?.some((field) => !field.hidden)))

  const tabOf = (m) => {
    if (navGroupById(m.navGroup) || NAV_GROUPS.some((group) => group.tabs.includes('ext:' + m.id)))
      return ''
    return m.tab
  }
  const accounts = new Map<string, { nickname?: string; selfId?: string; appId?: string }>(
    (st.connections || []).map((row) => [row.instanceId, row]),
  )
  const baseAccountName = (id) =>
    adapterAccountName(
      accounts.get(id),
      draft.ext?.[id]?.appId || draft.ext?.[id]?.selfId,
      '未连接',
    )
  const pluginGroup = (m) => {
    const kind = m.navigationKind || m.kind
    if (kind === 'adapter') return 'builtin'
    if (m.localDevelopment) return 'local-plugins'
    if (m.community || !m.builtin) return 'plugins'
    if (kind === 'service') return 'services'
    return m.navGroup || (m.builtin ? 'builtin' : 'plugins')
  }
  const extTabs = mods
    .filter(
      (m) =>
        !internalFeatures.has(m.id) &&
        pluginTab(m.id).startsWith('ext:') &&
        m.configured !== false && !m.baseDisabled,
    )
    .map((m) => ({
      id: 'ext:' + m.id,
      label: m.kind === 'adapter' ? adapterLabel(m) + ' · ' + baseAccountName(m.id) : m.name,
      ...(m.kind === 'adapter'
          ? adapterNavigation(
              adapterLabel(m),
              accounts.get(m.id),
              draft.ext?.[m.id]?.appId || draft.ext?.[m.id]?.selfId,
              baseAccountName(m.id),
            )
          : {}),
      ext: m.id,
      navGroup: pluginGroup(m),
      flag: m.flag ? `ext.${m.id}.${m.flag}` : '',
      flagDefault: getPath(m.defaults || {}, m.flag || ''),
    }))
  const instanceTabs = mods.flatMap((m) => {
    if (internalFeatures.has(m.id)) return []
    const instances = draft.ext?.[m.id]?.instances || []
    const isAdapter = m.kind === 'adapter'
    const names = instances.map((item, index) => {
      if (!isAdapter) return item.label || (/^[0-9a-f-]{36}$/i.test(item.id) ? '实例 ' + (index + 1) : item.id)
      const account = accounts.get(m.id + '@' + item.id)
      const customId =
        /^(?:bot-(?:[0-9a-f]{8}|[0-9a-f]{32})|(?:bot-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(
          item.id,
        )
          ? ''
          : item.id
      return adapterAccountName(
        account,
        item.config?.appId || item.config?.selfId,
        customId || '机器人 ' + (index + 1),
      )
    })
    const baseName = isAdapter && accounts.has(m.id) ? baseAccountName(m.id) : undefined
    const prefix = isAdapter ? adapterLabel(m) : m.name
    return instances.map((item, index) => {
      const name = names[index]
      const suffix =
        name === baseName || names.indexOf(name) !== names.lastIndexOf(name)
          ? '（实例 ' + (index + 1) + '）'
          : ''
      return {
        id: 'ext:' + m.id + '@' + item.id,
        ext: m.id,
        instance: item.id,
        label: prefix + ' · ' + name + suffix,
        navGroup: pluginGroup(m),
        ...(isAdapter
          ? adapterNavigation(
              prefix,
              accounts.get(m.id + '@' + item.id),
              item.config?.appId || item.config?.selfId,
              name,
              suffix ? index + 1 : undefined,
            )
          : {}),
      }
    })
  })
  const tabs = TABS.filter((t) => !pagePlugin(t.id) || mods.some((m) => m.id === pagePlugin(t.id) && m.configured !== false && !m.baseDisabled))
  tabs.splice(
    tabs.findIndex((t) => t.id === 'logs'),
    0,
    ...extTabs,
    ...instanceTabs,
  )
  const sandboxPage = boot.pages?.find(isLocalSandboxPage)
  const sandboxUrl = sandboxPage?.url
  const pageTabs = (boot.pages || [])
    .filter((p) => !isLocalSandboxPage(p) &&
      mods.some(
        (m) =>
          m.id === p.moduleId && (m.running || m.instances?.some((instance) => instance.running)),
      ),
    )
    .map((p) => ({
      id: 'page:' + p.path,
      label: p.name,
      page: p,
      navGroup: 'platform',
    }))
  tabs.splice(
    tabs.findIndex((t) => t.id === 'logs'),
    0,
    ...pageTabs,
  )
  const folderId = tab.startsWith('folder:') ? tab.slice(7) : ''
  if (folderId) tabs.push({ id: tab, label: folderTree?.groups.find(g => g.id === folderId)?.label || '分组' })
  const curTab = tabs.find((t) => t.id === navTabId) || tabs[0]
  const pageId = commandEditName || debugRoute ? tab : curTab.id
  const pageMod = mods.find(
    (m) => m.id === (curTab.page?.moduleId || curTab.ext || pagePlugin(curTab.id)),
  )
  const baseFieldDefaults = {
    ...defaultsRef.current,
    ext: Object.fromEntries(mods.map((m) => [m.id, m.defaults])),
  }
  const contributions = curTab.instance
    ? pageMod?.instances?.find((row) => row.id === curTab.instance)
    : databaseContribution(pageMod, mods)
  const notice = serviceNotice(contributions)
  const pageConnection =
    pageMod?.kind === 'adapter' &&
    st.connections?.find((row) => row.instanceId === curTab.id.slice(4))
  const selectedInstance =
    curTab.instance && cfg.ext?.[pageMod?.id]?.instances?.find((row) => row.id === curTab.instance)
  const disabledPage =
    pageMod &&
    (!pluginEnabled(pageMod) ||
      (!curTab.instance && pageMod.baseEnabled === false) ||
      selectedInstance?.enabled === false)
  const activeStartFailure = (() => {
    if (!startFailure || !pageMod || startFailure.modId !== pageMod.id) return null
    if ((startFailure.instance || '') !== (curTab.instance || '')) return null
    if (!disabledPage) return null
    if (pageMod.id === 'imagegen' || pageMod.settings?.length) {
      const missing = startupMissing(pageMod, curTab.instance, draft, draftBaseRef.current || cfg)
      if (!missing.length) return null
    }
    return startFailure
  })()
  const topStartupFailure =
    activeStartFailure?.message ||
    (contributions?.startupFailed && !contributions.running && !contributions.conflictWith && contributions.error
      ? '插件启动失败。' + contributions.error : '') ||
    (!disabledPage && contributions?.configError
      ? '插件启动失败。' + contributions.configError
      : !disabledPage &&
          curTab.id !== 'database' &&
          contributions?.serviceState === 'failed' &&
          !contributions?.running
        ? '插件启动失败。' + (contributions.serviceError || contributions.error || '')
        : '')
  const routeOf = (id) => pageTabs.find((t) => t.page.moduleId === id)
  const navTabs = tabs.map((t) => {
    const id = displayNameKey(t, t.ext || pagePlugin(t.id))
    const alias = Object.hasOwn(aliases, id) && aliases[id].trim()
    const title = alias || (t.ext && routeOf(t.ext) ? t.label + '设置' : t.label)
    return {
      ...t,
      ...(alias ? { compactAccount: undefined, accountOrder: undefined } : {}),
      pageTitle: title,
      navLabel: alias || t.sidebarLabel || title,
      renamed: !!alias,
    }
  })
  const selected = navTabs.find((t) => t.id === curTab.id)!
  const pageTitle = commandEditName
    ? '指令管理 · ' + commandEditName
    : debugRoute
      ? '工具调试 · ' + debugRoute[3]
      : selected.pageTitle
  const adapterTitle = pageMod?.kind === 'adapter' && !selected.renamed && pageTitle.split(' · ')
  const featuredPage = ['overview', 'appearance', 'about'].includes(pageId)
  const ambient = pageId === 'overview' && overviewMode === 'ambient'
  const showCrumbTitle = curTab.page || ['overview', 'market'].includes(pageId)
  const group =
    (selected.page && !isLocalSandboxPage(selected.page)) ||
    ['overview', 'global', 'messages', 'logs', 'database'].includes(selected.id)
      ? { label: '工作台' }
      : navGroupOf(selected)
  const voiceExtensions =
    curTab.id === 'voice' ? mods.filter((m) => hasUi(m) && tabOf(m) === 'voice') : []
  const PageView: React.ComponentType<any> = folderId ? Groups
    : debugRoute
      ? ToolDebug
      : commandEditName
        ? CommandEditor
        : curTab.page
          ? PluginPageFrame
          : curTab.ext
            ? ExtPage
            : nativePages[curTab.id] || Overview

  const usage = !curTab.page && pageMod?.usage && (
    <PluginUsage
      usage={pageMod.usage}
      extra={
        pageMod?.id === 'server-satori' ? (
          sandboxUrl ? <p>本机接入地址 <code>{new URL('/satori/v1', sandboxUrl).href}</code></p>
            : <p>本机接入地址暂不可用。</p>
        ) : pageMod?.id === 'adapter-onebot' && (selectedInstance ? selectedInstance.config : cfg.ext?.[pageMod.id])?.connectionMode === 'notrainmeow' ? (
          <NotRainMeowUsageLink
            running={Boolean(pageMod.running)}
            statusKey={
              String(pageConnection?.status || '') + ':' + String(pageMod.running || '')
            }
            toast={toast}
          />
        ) : null
      }
    />
  )

  const TAB_KEYS = {
    access: ['inboundAccess'],
    character: ['personaLook'],
    connect: ['workspaceDir'],
    global: [
      'model',
      'chatModels',
      'chatEfforts',
      'modelConfirmed',
      'commandPrefixes',
      'middlewareAfterCommand',
      'github',
      'modelAlerts',
      'owners',
      'ownerLevel',
      'permissions',
      'delegatedFiles',
      'notice',
      'approvalTimeoutSec',
      'approvalViaChat',
      'delegatedTaskMinutes',
      'timeZone',
    ],
    voice: ['voice'],
    stickers: ['stickers'],
    imagegen: ['imageGen'],
    video: ['video', 'local'],
    local: ['local'],
    speakup: ['speakUp', 'ext'],
    autotelic: [],
    mood: ['mood', 'memory'],
    song: ['song'],
    browser: ['browser'],
    security: ['security', 'update'],
  }
  const normalized = dirty ? (() => {

    const base = draftBaseRef.current || cfg
    const modules = st?.modules || []
    const defaults = st?.defaults
    const normDraft = canonicalizeConfig(draft, modules, defaults, base)
    const normBase = canonicalizeConfig(base, modules, defaults, base)
    return { normDraft, normBase }
  })() : null
  const tabDirty = (id) => {
    if (pageEdits.dirty && id === curTab.id) return true
    if (!normalized) return false
    const { normDraft, normBase } = normalized
    if (id === 'model') return !settingsEqual(normDraft.ext?.llm, normBase.ext?.llm)
    if (id === 'connect' && (!settingsEqual(normDraft.files?.dirs, normBase.files?.dirs) ||
        normDraft.files?.folderEnabled !== normBase.files?.folderEnabled)) return true
    if (id === 'security' && normDraft.group?.ownerTools !== normBase.group?.ownerTools) return true
    if (id === 'group') {
      const chatFields = ({ group, files, chatRooms, chat, forward, media }: Record<string, any>) => {
        const { ownerTools, ...policy } = group || {}
        const { dirs, folderEnabled, ...fileOptions } = files || {}
        return [policy, fileOptions, chatRooms, chat, forward, media]
      }
      return !settingsEqual(chatFields(normDraft), chatFields(normBase))
    }
    if (id === 'manage') {
      return !settingsEqual(normDraft.commands || {}, normBase.commands || {})
    }
    if (id === 'meme-wiki' || id.startsWith('ext:')) {
      const k = id === 'meme-wiki' ? id : id.slice(4).split('@')[0]
      if (k === 'ffmpeg' && normDraft.local?.ffmpegPath !== normBase.local?.ffmpegPath) return true
      if (
        k === 'asr' &&
        (!settingsEqual(normDraft.voice?.asr, normBase.voice?.asr) ||
          !settingsEqual(normDraft.voice?.asrApi, normBase.voice?.asrApi))
      ) {
        return true
      }
      return (
        !settingsEqual(normDraft.ext?.[k], normBase.ext?.[k]) ||
        !settingsEqual(normDraft.adapterRanges?.[id.slice(4)], normBase.adapterRanges?.[id.slice(4)]) ||
        !settingsEqual(normDraft.adapterChat?.[id.slice(4)], normBase.adapterChat?.[id.slice(4)])
      )
    }

    if (
      id === 'imagegen' &&
      !settingsEqual((normDraft.ext || {})['dsh-image'], (normBase.ext || {})['dsh-image'])
    )
      return true
    return (TAB_KEYS[id] || []).some((k) => !settingsEqual(normDraft[k], normBase[k]))
  }
  const dirtyIds = (rows) => {
    if (!normalized) return []
    const { normDraft, normBase } = normalized
    return rows.filter(({ moduleId, instance }) => {
      const key = instance ? moduleId + '@' + instance : moduleId
      const config = cfg => {
        const { instances, ...base } = cfg.ext?.[moduleId] || {}
        return instance ? instances?.find(row => row.id === instance) : base
      }
      const tab = pluginTab(moduleId)
      return !settingsEqual(config(normDraft), config(normBase)) ||
        !settingsEqual(normDraft.adapterRanges?.[key], normBase.adapterRanges?.[key]) ||
        !settingsEqual(normDraft.adapterChat?.[key], normBase.adapterChat?.[key]) ||
        (!instance && !tab.startsWith('ext:') && tabDirty(tab))
    }).map(row => row.id)
  }
  const canvas = {
    ...connectGroups({ reloadAccounts, dirtyIds, toast, go, tab }),
    connect: setReserved, instanceList, setInstanceList,
    labelOf: row => navTabs.find(t => t.id === instanceTab(row))?.navLabel,
    pluginActions: mod => {
      const instance = mod.instance || ''
      const row = folderTree?.instances.find(r => r.moduleId === mod.id && r.instance === instance)
      const running = instance ? mod.instances?.find(i => i.id === instance)?.running : mod.running
      const on = pluginEnabled(mod) && (instance ?
        cfg.ext?.[mod.id]?.instances?.find(i => i.id === instance)?.enabled !== false : mod.baseEnabled !== false)
      return {
        on, running, row, frozen: !!row && frozenGroups.has(row.groupId),
        toggle: () => changePlugin(mod, !on, instance).catch(err => toast(err.message, 'err')),
        reload: () => row && canvas.apply({ type: 'reload', id: row.id }),
        manage: () => setInstanceList(mod.id),
      }
    },
  }
  const currentRow = pageMod && folderTree?.instances.find(r => r.moduleId === pageMod.id && r.instance === (curTab.instance || ''))
  const locationGroup = folderId || currentRow?.groupId
  const pathView = folderTree && locationGroup && locationGroup !== folderTree.rootId && groupView(folderTree, locationGroup)
  const runtimeHint = !pageMod ? ''
    : pathView?.frozen ? (disabledPage ? '请先启用所属分组和当前实例。' : '请先启用所属分组。')
      : disabledPage ? '请先启用当前实例。'
        : !contributions?.running ? '当前实例尚未运行。' : ''
  const pathRows = pathView && (folderId ? pathView.breadcrumbs.slice(0, -1) : pathView.breadcrumbs)
  const tabGroup = (id: string) =>
    canvas.tree?.instances.find(row => row.moduleId === pagePlugin(id) && !row.instance)?.groupId
      ?? canvas.tree?.rootId
  const pairs = [
    [['security', '安全防护'], ['ext:outbound-filter', '输出关键词审查']],
  ].filter(pair => pair.every(([id]) => navTabs.some(t => t.id === id)) &&
    tabGroup(pair[0][0]) === tabGroup(pair[1][0]))
  const sidebarTabs = navTabs.filter(t => !(t.page && isLocalSandboxPage(t.page)) && !t.id.startsWith('folder:') && !pairs.some(pair => pair[1][0] === t.id))
  const relatedTabs = pairs.find(pair => pair.some(([id]) => curTab.id === id))
  const activeSidebarId = relatedTabs?.[0][0]
  const instanceRequest = (mod) => {
    const instance = mod.instance || ''
    const row = canvas.tree?.instances.find(r => r.moduleId === mod.id && r.instance === instance)
    if (!row) {
      canvas.refresh()
      toast('分组已更新，请刷新后再操作', 'err')
      return
    }
    return { id: mod.id, instance, uuid: row.id, revision: canvas.tree.revision }
  }
  async function copyConfiguration(mod) {
    if (dirty) return toast('请先保存或撤销当前更改', 'err')
    const request = instanceRequest(mod)
    if (!request) return
    const result = await post('/modules/instance/copy', request)
    if (!result.ok) return toast(result.message, 'err')
    await reloadAccounts()
    await canvas.locateCopy(mod.id, result.instance)
    await go(instanceTab({ moduleId: mod.id, instance: result.instance }))
    toast('已在原分组复制配置，副本已关闭。请重新填写密钥并核对账号。', 'ok')
  }
  async function removeConfiguration(mod) {
    if (dirty) return toast('请先保存或撤销当前更改', 'err')
    const adapter = mod.kind === 'adapter'
    const name = mod.instance ? mod.id + '@' + mod.instance : mod.id
    const request = instanceRequest(mod)
    if (!request) return
    const row = canvas.tree.instances.find(item => item.id === request.uuid)
    const label = canvas.labelOf(row) || mod.name || name
    const choice = await askDialog({
      title: '删除「' + label + '」的配置？',
      message: adapter
        ? '将断开此机器人，并移除专属于它的主人授权和会话规则。其他配置不受影响。'
        : '将移除此实例，保留已安装的插件和其他配置。',
      accept: '删除配置',
      destructive: true,
    })
    if (choice.action !== 'accept') return
    const result = adapter ? await post('/panel/connect/remove', { instance: name })
      : await post('/modules/instance/remove', request)
    if (!result.ok) return toast(result.message, 'err')
    rename(name, null)
    await reloadAccounts()
    canvas.refresh()
    if (instanceTab(row) === curTab.id) await canvas.show(row.groupId)
    toast(adapter ? '机器人已移除' : '已删除这份配置', 'ok')
  }
  const openPlugin = ({ moduleId, instance }) => {
    const target = instanceTab({ moduleId, instance })
    if (navTabs.some(row => row.id === target)) go(target)
    else toast('当前实例没有独立设置页面', 'err')
  }
  const showAppearance = guideReady && (guide === 'appearance' || (guide === 'auto' && !cfg.setupGuideDismissed))
  const checkMigration = guideReady && (showAppearance || guide === 'tour' || guide === 'migration')
  const showTour = guideReady && guide === 'tour'
  const tourConnect = showTour && tourSection(tourStep) === 'connect'
  const accountCards = pageId === 'overview' && (
    <AccountCards
      rows={enabledAccounts}
      onAdd={() => canvas.pickRoot()}
      go={go}
      toast={toast}
      reload={reload}
      right={
        lastSyncAt ? (
          <div className="ab-account-controls">
            <small className="ab-muted">{timeAgo(lastSyncAt) + '更新'}</small>
          </div>
        ) : null
      }
    />
  )

  const toggleRuntime = (v: boolean) => {
    if (dirtyRef.current) return toast('请先保存或撤销当前更改', 'err')
    return quickToggle('enabled', v)
  }
  const frozenGroups = new Set<string>()
  if (folderTree) {
    const parents = new Map(folderTree.groups.map(g => [g.id, g]))
    for (const group of folderTree.groups) {
      for (let g = group; g; g = parents.get(g.parentId)) {
        if (!g.enabled) { frozenGroups.add(group.id); break }
      }
    }
  }
  const renderTabMark = (t) => {
    const mod = mods.find((m) => m.id === (t.page?.moduleId || t.ext || pagePlugin(t.id)))
    const instance = mod?.instances?.find((row) => row.id === t.instance)
    const saved = t.instance && cfg.ext?.[mod?.id]?.instances?.find((row) => row.id === t.instance)
    const account =
      mod?.kind === 'adapter' && st.connections?.find((row) => row.instanceId === t.id.slice(4))
    const changing =
      transition?.id === mod?.id &&
      transition &&
      (!transition.instance || transition.instance === t.instance)
    const dot = (status, label) => (
      <i
        className="ab-dot v2-status"
        data-status={status}
        role="img"
        aria-label={label}
        title={label}
      />
    )
    const status = () => {
      if (changing) return dot('pending', transition.enabled ? '正在启动' : '正在停用')
      if (mod) {
        const item = instance || (!t.instance && mod)
        if (item?.startupFailed && item.error && !item.running) return dot('error', item.error)
        if (
          !pluginEnabled(mod) ||
          (!t.instance && mod.baseEnabled === false) ||
          saved?.enabled === false ||
          account?.stage === 'disabled'
        )
          return dot('off', '已停用')
        const placement = folderTree?.instances.find(r => r.moduleId === mod.id && r.instance === (t.instance || ''))
        if (placement && frozenGroups.has(placement.groupId)) return dot('off', '上级分组已停用')
        if (!item) return dot('unknown', '等待实例状态')
        if (item.error) return dot('error', item.error)
        if (account) {
          if (account.status === 'online') return dot('ready', '已连接')
          if (account.stage === 'connecting') return dot('pending', '正在连接')
          return dot('error', account.reason || '未连接')
        }
        if (item.serviceState === 'testing') return dot('pending', '正在检测服务')
        if (item.serviceState === 'failed') return dot('error', item.serviceError || '服务检测失败')
        if (item.running && (item.serviceState === 'configured' || item.serviceState === 'untested'))
          return dot('ready', '运行中，尚未验证服务调用')
        return item.running ? dot('ready', '运行中') : dot('error', '已启用，尚未运行')
      }
      if (!t.flag && !t.flagFn) return null
      const active = t.flagFn ? t.flagFn(cfg) : (getPath(cfg, t.flag) ?? t.flagDefault)
      return active ? dot('ready', '已启用') : dot('off', '已停用')
    }
    return (
      <Fragment>
        {tabDirty(t.id) && <i className="dirty" title="有未保存的改动" />}
        {status()}
      </Fragment>
    )
  }
  return (
    <div
      className="ab-root"
      onClickCapture={rememberTrigger}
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
      <PointerLight />
      {pageId === 'appearance' && <span className="ab-palette-underlay" aria-hidden /> }
      <div className="window-light" aria-hidden>
        {schemeKey.startsWith('default-')
          ? <CanvasArtwork accent={activeAccent(appearance.accent, schemeKey)} dark={schemeKey === 'default-dark'} />
          : extension?.scene
            ? <div className="ab-theme-scene" style={{ backgroundImage: 'url(/aurabot/api' + extension.scene + ')' }} />
            : <ThemeArtwork artwork={extension?.artwork} />}
      </div>
      {extensionCss && <style>{extensionCss}</style>}
      {checkMigration && (
        <WelcomeMigration
          visible={guide === 'migration'}
          next={() => {
            const add = pendingTourAdd.current
            pendingTourAdd.current = false
            void closeGuide(false)
            if (add) canvas.pickRoot(platformSearch)
          }}
          refresh={reloadAccounts}
        />
      )}
      {showAppearance && (
        <WelcomeAppearance
          appearance={appearance}
          changeAppearance={changeAppearance}
          extraThemes={extraThemes}
          next={() => setGuide('tour')}
          close={() => setGuide('migration')}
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
          close={() => setGuide('migration')}
          finish={() => setGuide('migration')}
        />
      )}
      {reserved && (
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
      <PanelLayout
        preview={showTour && !tourConnect}
        navigation={
          <NavBar
            tour={showTour ? tourSection(tourStep) : null}
            canvas={canvas}
            tabs={sidebarTabs}
            cur={activeSidebarId ? sidebarTabs.find(t => t.id === activeSidebarId) || selected : selected}
            go={go}
            mods={mods}
            rename={rename}
            onlineLabel={
              rows.length ? online.length + ' / ' + rows.length + ' 个实例在线' : '暂无启用的实例'
            }
            runtimeStatus={<RuntimeStatus rows={rows} toast={toast} />}
            remove={removeConfiguration}
            add={copyConfiguration}
            mark={renderTabMark}
          />
        }
      >
        {dirty && <SaveBar save={save} discard={discardDraft} busy={savingPage} />}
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
                    title="机器人总开关"
                    on={cfg.enabled}
                    onChange={toggleRuntime}
                  />
                </label>
              </Fragment>
            )}
            <IconButton variant="secondary"
              className="ab-topbar-mode-btn"
              title={ambient ? '切换到运行概览仪表盘' : '切换到聚焦陪伴视图'}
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
        <section
          key={pageId}
          data-page={pageId}
          className={cx(
            'ab-view',
            [
              'global',
              'connect',
              'security',
              'voice',
              'imagegen',
              'local',
              'video',
              'group',
              'speakup',
              'meme-wiki',
              'autotelic',
            ].includes(curTab.id) && 'ab-form-layout',
          )}
          aria-label={pageTitle}
        >
          {curTab.id === 'group' && window.history?.state?.aurabotRoute?.from === 'access' && (
            <Btn small kind="ghost" onClick={() => history.back()}>
              ‹ 返回会话限制
            </Btn>
          )}
          {!featuredPage && !curTab.page && curTab.id !== 'market' && (
            <div className="ab-view-heading">
              <h2 className="ab-view-title">
                {debugRoute ? (
                  <>
                    工具调试<span className="ab-debug-separator"> · </span>
                    <span className="ab-debug-name">{debugRoute[3]}</span>
                  </>
                ) : (
                  relatedTabs ? relatedTabs[0][1] : adapterTitle?.length === 2 ? (
                    <>{adapterTitle[0]}<span className="ab-adapter-account">{adapterTitle[1]}</span></>
                  ) : pageTitle
                )}
              </h2>
              {(folderId || curTab.id === 'global') && <GroupActions canvas={canvas} root={!folderId} />}
              {pageMod && (
                <PluginControls
                  canvas={canvas}
                  rename={rename}
                  title={pageTitle}
                  key={pageMod.id + '@' + (curTab.instance || '')}
                  copyConfiguration={copyConfiguration}
                  removeConfiguration={removeConfiguration}
                  mod={pageMod}
                  instance={curTab.instance}
                  {...props}
                />
              )}
            </div>
          )}
          {relatedTabs && <div className="ab-page-tabs">
            <Seg sliding value={curTab.id} tabs={{ label: relatedTabs[0][1] + '设置' }}
              options={relatedTabs.map(([value, label]) => ({ value, label }))}
              onChange={id => { if (curTab.id !== id) void go(id) }} />
          </div>}
          {!curTab.page && !commandEditName && !debugRoute && (
            <div key={'capabilities:' + curTab.id} className="ab-capabilities">
              <CapabilityNotice
                title="已注册指令"
                usage="点击可编辑别名、冷却与权限"
                names={contributions?.commands}
                command
                onSelectCommand={(cmdName) => {
                  setCommandReturnTab(curTab.id)
                  go('cmd:' + cmdName)
                }}
              />
              <CapabilityNotice
                title="已提供工具"
                usage="由 AI 调用"
                names={contributions?.tools}
              />
              <CapabilityNotice
                title="已提供服务"
                usage="可由插件通过 ctx 调用"
                names={contributions?.services}
                accountServices={pageMod?.kind === 'adapter'}
                unit="个服务"
              />
              {rendererGroups(contributions).map((group) => (
                <CapabilityNotice key={group.title} {...group} unit={group.title === 'XML 渲染器' ? '个渲染器' : '个元素'} />
              ))}
            </div>
          )}
          {currentRow && pathView?.frozen && !disabledPage &&
            <p className="ab-note" role="status">当前实例已开启，因上级分组停用而暂停运行。</p>}
          {!curTab.page && startingAdapter !== pageMod?.id && disabledPage && (
            <p className="ab-note ab-service-off" role="status">
              {pageMod?.panel && !pageMod.settings?.length ? '插件已停用。可查看面板，联网操作需先启用。' : '插件已停用。配置可以先保存，启用后生效。'}
            </p>
          )}
          {!curTab.page && topStartupFailure && (
            <p className="ab-note err" role="alert">
              {topStartupFailure}
            </p>
          )}
          {startingAdapter && startingAdapter === pageMod?.id && (
            <p className="ab-note" role="status">
              正在启用适配器，等待连接…
            </p>
          )}
          {!contributions?.configError &&
            pageConnection &&
            startingAdapter !== pageMod?.id &&
            !disabledPage && (
              <p
                role="status"
                className={
                  'ab-note' +
                  (pageConnection.status === 'error'
                    ? ' err'
                    : pageConnection.status === 'online'
                      ? ' ab-service-ready'
                      : ' warn')
                }
              >
                {pageConnection.status === 'online'
                  ? '连接成功 · ' +
                    (pageConnection.nickname ||
                      pageConnection.appId ||
                      pageConnection.selfId ||
                      pageConnection.id)
                  : (pageConnection.status === 'disabled' || pageConnection.reason === '已停用'
                      ? '正在启用适配器，等待连接…'
                      : pageConnection.reason || '正在连接') + '。可在下方修改连接参数并保存。'}
              </p>
            )}
          {!curTab.page && curTab.id !== 'database' && !disabledPage && !pathView?.frozen && notice && (
            <p className={cx('ab-note', notice.tone)} role="status">{notice.text}</p>
          )}
          {!curTab.page && pageMod?.kind === 'adapter' && (
            <AdapterChatCard
              key={'chat:' + curTab.id + (adapterChatTab === curTab.id ? ':open' : ':closed')}
              instance={curTab.instance ? pageMod.id + '@' + curTab.instance : pageMod.id}
              initialOpen={adapterChatTab === curTab.id}
              personas={st.personas} draft={draft} setDraft={setDraft}
            />
          )}
          {!curTab.page && pageMod?.kind === 'adapter' && (
            <AdapterRangeCard
              key={'range:' + curTab.id}
              instance={curTab.instance ? pageMod.id + '@' + curTab.instance : pageMod.id}
              connections={st.connections || []}
              ranges={draft.adapterRanges || {}}
              onChange={(instance, value) => setDraft((prev) => ({
                ...prev, adapterRanges: { ...prev.adapterRanges, [instance]: value },
              }))}
            />
          )}
          {!curTab.ext && curTab.id !== 'database' && usage}
          <FieldDefaults.Provider value={baseFieldDefaults}>
            <FieldSaved.Provider value={st.config}>
              <TabBoundary onHome={() => go('overview')}>
                <PageEdits.Provider value={{ register: pageEdits.register, confirmLeave }}>
                  <PageView
                    {...props}
                    usage={usage}
                    backupPreview={curTab.id === 'backup' ? backupPreview : undefined}
                    triggerFieldSpotlight={triggerFieldSpotlight}
                    debugRoute={debugRoute}
                    name={commandEditName || undefined}
                    returnTab={commandReturnTab || undefined}
                    initialManageTab={manageEntry.current}
                    onSelectCommand={(cmdName) => {
                      setCommandReturnTab(curTab.id)
                      go('cmd:' + cmdName)
                    }}
                    canvas={canvas}
                    openPlugin={openPlugin}
                    navTabs={sidebarTabs}
                    markTab={renderTabMark}
                    lastSyncAt={lastSyncAt}
                    onAddBot={tourConnect ? () => {
                      pendingTourAdd.current = true
                      setGuide('migration')
                    } : canvas.pickRoot}
                    openLayoutTour={() => {
                      setTourStep(0)
                      setGuide('appearance')
                    }}
                    accountCards={accountCards}
                    runState={status}
                    overviewMode={overviewMode}
                    overviewVisit={overviewVisit}
                    appearance={appearance}
                    changeAppearance={changeAppearance}
                    dirty={dirty}
                    reloadAccounts={reloadAccounts}
                    instance={curTab.instance}
                    runtimeHint={runtimeHint}
                    page={curTab.page}
                    mod={curTab.ext}
                    extensions={voiceExtensions}
                  />
                </PageEdits.Provider>
              </TabBoundary>
            </FieldSaved.Provider>
          </FieldDefaults.Provider>
        </section>
        {curTab.ext || curTab.id === 'voice'
          ? null
          : mods
              .filter(
                (m) =>
                  hasUi(m) &&
                  tabOf(m) === curTab.id &&
                  !(curTab.id === 'imagegen' && m.id === 'dsh-image'),
              )
              .map((m) => (
                <div key={'embed-' + m.id} style={{ marginTop: 14 }}>
                  <ExtPage {...props} mod={m.id} embedded />
                </div>
              ))}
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

function ViewTitle({ text }: { text: string }) {
  if (!text || text.length > 24) return <>{text}</>
  return <TextReveal key={text} as="span" by="char" text={text} stagger={Math.min(34, 165 / text.length)} duration={460} />
}
