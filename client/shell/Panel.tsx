import { sandboxAdapterId } from '../../src/core/bot/sandbox.ts'
import React from '../core/ui/react.ts'
import { isLocalSandboxPage } from '../core/ui/page-url.ts'
import { logPages } from '../../packages/modules/logger/web/client.ts'
import { canonicalizeConfig, settingsEqual } from '../core/ui/settings-equal.ts'
import { paletteCss } from '../../src/core/config/appearance-css.ts'
import { describeChanges } from '../core/ui/change-summary.ts'
import { pluginChange } from '../core/ui/plugin-draft.ts'
import { internalFeatures } from '../core/nav.ts'
import { resolvedKey, writeAppearance } from '../tabs/system/theme-state.ts'
import { databasePages } from '../../packages/modules/database/web/client.ts'
import { appearancePages, initialAppearance } from '../tabs/appearance/client.ts'
import { watchServiceHealth } from './service-health.ts'
import { askDialog, confirmAction } from '../core/ui/dialog.ts'
import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from '../core/ui/react.ts'
import { WelcomeAppearance } from './WelcomeAppearance.tsx'
import { WelcomeMigration } from './WelcomeMigration.tsx'
import { openV1 } from './V1Rollback.tsx'
import { StartupFailure } from './StartupFailure.tsx'
import { LayoutTour, tourSection } from './LayoutTour.tsx'
import { RuntimeStatus } from './runtime-status.ts'
import { LivingEyes } from '../core/ui/brand-mark.ts'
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
  pagePlugin,
  NAV_GROUPS,
  NavBar,
  TABS,
  TAB_MODS,
  TabBoundary,
  navGroupById,
  navGroupOf,
} from '../core/nav.ts'
import { Btn, FieldDefaults, FieldSaved, Switch, cx, useStyle } from '../core/ui/ui.ts'
import { chatPages } from '../../packages/modules/chat/web/client.ts'
import { Access, GlobalAccess } from '../tabs/chat/access.ts'
import { autotelicPages } from '../../packages/modules/autotelic/web/client.ts'
import { workspacePages } from '../tabs/workspace/client.ts'
import {
  adapterAccountName,
  adapterLabel,
  adapterSidebarLabel,
  isAccountEnabled,
} from '../core/ui/bot-account.ts'
import { AccountCards, Bots, NewBot, WelcomeGuide } from '../tabs/bots/client.ts'
import { purposePages } from '../../packages/modules/purpose/web/client.ts'
import { memeWikiPages } from '../../packages/modules/meme-wiki/web/client.ts'
import { moduleWishPages } from '../../packages/modules/module-wish/web/client.ts'
import { config as videoConfig } from '../../packages/modules/video/config.ts'
import { rootConfigPage } from '../tabs/system/RootConfigForm.tsx'
import { imagePages } from '../../packages/modules/imagegen/web/client.ts'
import { memoryPages } from '../../packages/modules/memory/web/client.ts'
import { modelPages } from '../../packages/modules/llm/web/client.ts'
import { PluginUsage } from '../tabs/system/plugin-usage.ts'
import { PluginFilterCard } from '../tabs/system/PluginFilterCard.tsx'
import { ToolDebug } from '../tabs/manage/ToolDebug.tsx'
import { CommandEditor } from '../tabs/manage/CommandEditor.tsx'
import { ExtPage, Market, Modules } from '../tabs/system/modules.ts'
import { imageGenSavedFlags, imageGenStartupFields } from '../../src/core/config/shape/imagegen.ts'
import { findMissingRequiredFields } from '../tabs/system/schema-field.ts'
import {
  AdapterScopeStrip,
  applyScopedDraftUpdate,
  buildScopedDraft,
  buildScopedFieldDefaults,
  collectBotScopeOptions,
  supportsAdapterScope,
  type BotScopeOption,
} from '../tabs/system/BotScopeBar.tsx'
import { PluginPageFrame } from '../tabs/system/page.ts'
import { moodPages } from '../../packages/modules/mood/web/client.ts'
import { browserPages } from '../../packages/modules/browser/web/client.ts'
import { About, Manage, Overview } from '../tabs/overview/overview.ts'
import { personaPages } from '../../packages/modules/persona/web/client.ts'
import { stickerPages } from '../../packages/modules/stickers/web/client.ts'
import { songPages } from '../../packages/modules/song/web/client.ts'
import { Backup, LocalApi, Security } from '../tabs/system/system.ts'
import { ArchiveBox } from '../tabs/system/ArchiveBox.tsx'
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
  archive: ArchiveBox,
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
  video: rootConfigPage(videoConfig, '生视频', {
    redirects: {
      'video.provider': {
        custom: {
          tab: 'local',
          label: '前往自定义服务 →',
          hint: '自定义视频接口统一在「自定义服务」中通过脚本接入，无需手工填写请求模板。',
        },
      },
    },
  }),
  ...purposePages,
  ...memeWikiPages,
  ...moduleWishPages,
  ...autotelicPages,
  ...moodPages,
  ...memoryPages,
  ...songPages,
  local: LocalApi,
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

function PanelLayout({ navigation, children }) {
  return (
    <div className="ab-wrap">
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
  onSelectCommand,
}: {
  title: string
  usage: string
  names?: string[]
  command?: boolean
  onSelectCommand?: (name: string) => void
}) {
  if (!names?.length) return null
  const list = (items: string[]) => (
    <ul>
      {items.map((name) => (
        <li key={name}>
          {command && onSelectCommand ? (
            <button
              type="button"
              className="ab-capability-cmd-btn"
              title={'点击编辑 ' + name + ' 指令设置'}
              onClick={() => onSelectCommand(name)}
            >
              <code>{name}</code>
            </button>
          ) : (
            <code>{name}</code>
          )}
        </li>
      ))}
    </ul>
  )
  const preview = names.length > 5 ? 2 : names.length
  return (
    <section className="ab-note ab-capability-note" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <span className="ab-muted">{usage}</span>
      </header>
      {list(names.slice(0, preview))}
      {preview < names.length && (
        <details>
          <summary>
            {'其余 ' + (names.length - preview) + (command ? ' 条指令' : ' 个工具')}
          </summary>
          {list(names.slice(preview))}
        </details>
      )}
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
  useStyle()
  const [transition, setTransition] = useState(null)
  const [commandReturnTab, setCommandReturnTab] = useState('')
  const startingAdapter = transition?.enabled && transition.kind === 'adapter' ? transition.id : ''
  const [appearance, setAppearance] = useState(initialAppearance)
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches || false,
  )
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(media.matches)
    const sync = (e) => {
      if (['aurabot.theme', 'aurabot.mode', 'aurabot.accent'].includes(e.key))
        setAppearance(initialAppearance())
    }
    media.addEventListener('change', update)
    window.addEventListener('storage', sync)
    return () => {
      media.removeEventListener('change', update)
      window.removeEventListener('storage', sync)
    }
  }, [])
  const changeAppearance = (next, event?) => {
    const apply = () => {
      setAppearance(next)
      try {
        writeAppearance(localStorage, next)
      } catch {}
    }
    if (
      !document.startViewTransition ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      apply()
      return
    }
    const x = event?.clientX || innerWidth / 2,
      y = event?.clientY || innerHeight / 2
    const transition = document.startViewTransition(async () => {
      apply()
      await new Promise<void>((done) => setTimeout(done, 0))
    })
    transition.ready
      .then(() =>
        document.documentElement.animate(
          [
            { clipPath: 'circle(0 at ' + x + 'px ' + y + 'px)' },
            {
              clipPath:
                'circle(' + Math.hypot(innerWidth, innerHeight) + 'px at ' + x + 'px ' + y + 'px)',
            },
          ],
          { duration: 225, pseudoElement: '::view-transition-new(root)' },
        ),
      )
      .catch(() => {})
  }
  const [st, setSt] = useState(null)
  const [err, setErr] = useState('')
  const [draft, setDraft] = useState(null)
  const [tab, setTab] = useState(() => {
    try {
      return (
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
  const [toastMsg, setToastMsg] = useState(null)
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
    'entries',
    'sharing',
  ])
  const [botScopes, setBotScopes] = useState({} as Record<string, string>)
  const [pendingBotScopes, setPendingBotScopes] = useState({} as Record<string, string[]>)
  const [boot, setBoot] = useState(null)
  const [bootErr, setBootErr] = useState(null)
  const [ready, setReady] = useState(false)
  const [lastSyncAt, setLastSyncAt] = useState(0)
  const toastTimer = useRef(null)
  const dirtyRef = useRef(false)
  const defaultsRef = useRef({})
  const draftBaseRef = useRef(null)
  const [saveConflict, setSaveConflict] = useState('')
  const saveRef = useRef(null)
  const pluginStartRef = useRef(0)

  const toast = (m, kind) => {
    const text = String(m || '')
    const k = kind || (/失败|出错|没成功|不能|读不到|连不上/.test(text) ? 'err' : '')
    setToastMsg({ text, kind: k })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToastMsg(null), 3200)
  }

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
    setSt(r)
    return r
  }, [])
  const bootRef = useRef(null)
  const configRevRef = useRef(null)
  const draftSnapRef = useRef(null)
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
    let started = Date.now()
    const clear = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    const attempt = async () => {
      if (stopped) return
      const r = await sharedPanelGet('/panel/bootstrap', {
        timeout: 8000,
        registry: readRegistry.current,
      })
      if (stopped) return
      if (r?.code === 'STARTUP_FAILED') {
        setBootErr({
          code: 'STARTUP_FAILED',
          message: r.reason?.message || r.message,
          hint: r.reason?.hint || '',
          rollback: r.rollback || null,
        })
        return
      }
      if (!r || r.ok === false) {
        if (r?.code === 'AUTH' || Date.now() - started >= 12000)
          setBootErr({
            code: r?.code || 'CONNECT',
            message: r?.message || '暂时连不上插件',
          })
        if ((r && r.code) === 'AUTH') return
        timer = setTimeout(attempt, delay)
        delay = Math.min(delay * 2, 4000)
        return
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
        const failed = !sr || sr.ok === false ? sr : cr
        setBootErr({
          code: failed?.code || (!sr || sr.ok === false ? 'STATE' : 'CONFIG'),
          message: failed?.message,
        })
        if (failed?.code === 'AUTH') return
        timer = setTimeout(attempt, delay)
        delay = Math.min(delay * 2, 4000)
        return
      }
      setBootErr(null)
      setReady(true)
    }
    retryRef.current = () => {
      clear()
      delay = 400
      started = Date.now()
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
      if (r.connections) {
        setSt((prev) => {
          if (!prev) return prev
          return { ...prev, connections: r.connections }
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
    tick()
    return () => {
      stopped = true
      clear()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [ready])
  useEffect(() => {
    if (ready && st?.config?.enabled) return watchServiceHealth(setSt, setBoot)
  }, [ready, st?.config?.enabled])
  const navigating = useRef(false)
  const focusAfterNavigation = useRef('')
  useEffect(() => {
    const target = focusAfterNavigation.current
    focusAfterNavigation.current = ''
    setStartFailure(null)

    const content = document.getElementById?.('aurabot-content')
    if (content) content.scrollTop = 0
    if (target) document.getElementById(target)?.focus()
  }, [tab])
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
  const pageTransition = useRef(null)
  const go = async (id, focusId = '', fromHistory = false) => {
    if (id === tab) return true
    if (navigating.current) return false
    if (dirtyRef.current) {
      navigating.current = true
      try {
        const choice = await askDialog({
          title: pageTitle + '有未保存的更改',
          message: describeChanges(
            draftBaseRef.current,
            draft,
            mods,
            (id) => navTabs.find((t) => t.id === pluginTab(id))?.navLabel,
          ),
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
    if (id === 'manage' || id === 'commands') {
      manageEntry.current =
        id === 'commands' || tab.startsWith('cmd:')
          ? 'commands'
          : focusId === 'ab-manage-tools' || tab.startsWith('tool-debug:')
            ? 'tools'
            : undefined
    }
    focusAfterNavigation.current = focusId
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
    if (
      guide !== 'tour' &&
      document.startViewTransition &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      const content = document.getElementById('aurabot-content')
      content?.setAttribute('data-route-transition', '')
      const transition = document.startViewTransition(async () => {
        setTab(id)
        await new Promise<void>((done) => setTimeout(done, 0))
      })
      pageTransition.current = transition
      void transition.finished.finally(() => {
        if (pageTransition.current !== transition) return
        content?.removeAttribute('data-route-transition')
        pageTransition.current = null
      })
    } else setTab(id)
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

  const dirty = useMemo(() => {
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
  dirtyRef.current = dirty
  const setD = (d) => setDraft(d)
  const discardDraft = () => {
    dirtyRef.current = false
    setSaveConflict('')
    setPendingBotScopes({})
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
      if (k === 'group' || k === 'memory' || k === 'botOverrides') continue
      if (changed(rest[k], baseline ? baseline[k] : undefined)) body[k] = rest[k]
    }
    if (changed(rest.botOverrides || {}, baseline?.botOverrides || {})) {
      const nextOverrides: Record<string, any> = clone(rest.botOverrides || {})
      for (const pluginId of Object.keys(baseline?.botOverrides || {})) {
        if (!Object.hasOwn(nextOverrides, pluginId)) nextOverrides[pluginId] = null
      }
      body.botOverrides = nextOverrides
    }

    if (changed(rest.inboundAccess, baseline.inboundAccess))
      expected.inboundAccess = baseline.inboundAccess
    if (changed(rest.chatRooms, baseline.chatRooms)) expected.chatRooms = baseline.chatRooms
    if (changed(allow?.groups, baseline.allow?.groups)) {
      body.allow = { groups: allow.groups }
      expected.groups = baseline.allow.groups
    }
    if (changed(rest.group?.moduleOnlyGroups, baseline.group?.moduleOnlyGroups))
      expected.groups = baseline.allow.groups
    if (changed(rest.group, baseline.group)) {
      body.group = rest.group
      expected.group = baseline.group
    }
    if (changed(rest.memory, baseline.memory)) {
      const mem = clone(rest.memory || {})
      if (changed(mem.passiveGroups, baseline.memory?.passiveGroups))
        expected.passiveGroups = baseline.memory?.passiveGroups
      else delete mem.passiveGroups
      if (Object.keys(mem).length) body.memory = mem
    }
    if (Object.keys(expected).length) body._groupSettingsBase = expected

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
      setSt(r)
      setDraft(clone(r.config))
      toast(r.message || '保存好了', 'ok')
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
            ...(r.modules && { modules: r.modules }),
          }
        : prev,
    )
    toast(r.message || '保存好了', 'ok')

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
  const save = async (override?) => {
    if (savingRef.current) return false
    savingRef.current = true
    try {
      const ok = await saveImpl(override)
      if (ok) setSavedAt(Date.now())
      return ok
    } catch (error) {
      toast('保存失败：' + (error && error.message ? error.message : error), 'err')
      return false
    } finally {
      savingRef.current = false
    }
  }
  saveRef.current = save

  const quickToggle = async (path, v) => {
    if (path === 'enabled' && !v) {
      const res = await askDialog({
        title: '确认关闭机器人总开关吗？',
        message: '将停用全部插件，断开平台账号和聊天沙盒，取消定时任务并停止模型调用。再次开启时会按原配置恢复。',
        accept: '确认关闭',
      })
      if (res.action !== 'accept') return
    }
    await save(
      setPath(dirtyRef.current ? draft : clone(draftBaseRef.current || st.config), path, v),
    )
  }

  const toggleRun = async (which, v) => {
    const base = clone(dirtyRef.current ? draft : draftBaseRef.current || st.config)
    await save(setPath(base, 'debug', Boolean(v)))
  }

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirtyRef.current) {
        e.preventDefault()
        saveRef.current && saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const [guide, setGuide] = useState('auto')
  const [tourStep, setTourStep] = useState(0)

  const commandEditName = String(tab).startsWith('cmd:') ? tab.slice(4) : ''
  const debugRoute = /^tool-debug:(overview|manage):([^:]+):(.+)$/.exec(String(tab))
  const navTabId = commandEditName || tab === 'commands' || debugRoute ? 'manage' : tab

  if (!ready || !st || !draft) {
    const hintMap = {
      TIMEOUT: '连接插件用时较长，正在重新读取。',
      BOOTSTRAPPING: '插件正在启动：核心还没就绪，会自动重试。',
      CONNECT: bootErr?.message || '暂时连不上插件，请检查 Harness 连接。',
      AUTH: '权限受限：当前身份没有打开 Aurabot 面板的权限。',
      STATE: bootErr?.message || '暂时读不到插件状态。',
      CONFIG: bootErr?.message || '暂时读不到插件配置。',
    }
    const hint = bootErr ? hintMap[bootErr.code] || bootErr.message || '暂时连不上插件' : ''
    const canRetry = Boolean(bootErr && bootErr.code !== 'AUTH' && retryRef.current)
    const shellTabs = TABS
    const shellCur = shellTabs.find((t) => t.id === navTabId) || shellTabs[0]
    return (
      <div
        className="ab-root"
        data-scheme={resolvedKey(appearance, systemDark, boot?.themes)}
        data-accent={appearance.accent}
      >
        {boot?.themes && <style>{Object.entries(boot.themes).map(paletteCss).join('\n')}</style>}
        <PanelLayout
          navigation={<NavBar tabs={shellTabs} cur={shellCur} go={go} mark={() => null} />}
        >
          <section className="ab-boot" aria-label="正在连接">
            <span className="ab-boot-mark" aria-hidden>
              <LivingEyes size={84} />
            </span>
            <div>
              <small>{boot && boot.version ? 'AuraBot v' + boot.version : 'AuraBot'}</small>
              <h1>AuraBot</h1>
              <p>
                <i data-state={bootErr ? 'err' : ''} aria-hidden />
                {(bootErr ? '还没就绪' : '读取中') + ' · 正在读取面板…'}
              </p>
            </div>
          </section>
          <div className="ab-boot-note">
            {bootErr?.code === 'STARTUP_FAILED' ? (
              <StartupFailure
                failure={bootErr}
                retry={() => retryRef.current && retryRef.current()}
              />
            ) : bootErr ? (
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
                    ? '请联系宿主管理员确认权限。'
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
        {toastMsg ? (
          <div className={cx('ab-toast', toastMsg.kind)} role="status">
            {toastMsg.text}
          </div>
        ) : null}
      </div>
    )
  }
  const cfg = st.config
  const enabledAccounts = (st.connections || []).filter(isAccountEnabled)
  const rows = enabledAccounts.filter((row) => row.instanceId !== sandboxAdapterId)
  const online = rows.filter((row) => row.stage === 'connected')
  const conn = online.length > 0
  const status = !cfg.enabled
    ? { cls: '', text: '休息中（总开关关着）' }
    : !conn
      ? { cls: 'err', text: '没有机器人在线' }
      : cfg.debug
        ? { cls: 'warn', text: '在线 · 调试' }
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
      return findMissingRequiredFields(
        imageGenStartupFields,
        values.imageGen,
        imageGenSavedFlags(values.imageGen, baseline.imageGen),
      )
    }
    const settings = (config) => {
      const ext = config?.ext?.[mod.id] || {}
      const overrides =
        instance && Array.isArray(ext.instances)
          ? ext.instances.find((row) => (row?.id ?? row?.name) === instance)?.config || {}
          : {}
      return { values: { ...mod.defaults, ...ext, ...overrides }, flags: instance ? overrides : ext }
    }
    return findMissingRequiredFields(
      mod.settings || [],
      settings(values).values,
      settings(baseline).flags,
    )
  }
  const changePlugin = async (mod, enabled, instance = '') => {
    if (mod?.locked && enabled === false)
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
          message: '将使用上次保存的配置启动插件。本页草稿会保留，可随时用底部的「保存设置」提交。',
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
    extraThemes: boot?.themes || {},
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
      '未登录机器人',
    )
  const pluginGroup = (m) => {
    const kind = m.navigationKind || m.kind
    if (kind === 'adapter') return 'adapters'
    if (kind === 'service') return 'services'
    return m.navGroup || (m.builtin ? 'builtin' : 'plugins')
  }
  const extTabs = mods
    .filter(
      (m) =>
        !internalFeatures.has(m.id) &&
        pluginTab(m.id).startsWith('ext:') &&
        (m.kind !== 'adapter' || accounts.has(m.id)),
    )
    .map((m) => ({
      id: 'ext:' + m.id,
      label: m.kind === 'adapter' ? adapterLabel(m) + ' · ' + baseAccountName(m.id) : m.name,
      sidebarLabel:
        m.kind === 'adapter'
          ? adapterSidebarLabel(
              m.id,
              accounts.get(m.id),
              draft.ext?.[m.id]?.appId || draft.ext?.[m.id]?.selfId,
              baseAccountName(m.id),
            )
          : undefined,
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
      if (!isAdapter) return item.id
      const account = accounts.get(m.id + '@' + item.id)
      const customId =
        /^bot-(?:[0-9a-f]{8}|[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(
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
        sidebarLabel: isAdapter
          ? adapterSidebarLabel(
              m.id,
              accounts.get(m.id + '@' + item.id),
              item.config?.appId || item.config?.selfId,
              name,
            )
          : undefined,
      }
    })
  })
  const tabs = TABS.filter(
    (t) => t.id !== 'database' || mods.some((m) => m.id === 'database' && m.running),
  ).filter((t) => !pagePlugin(t.id) || mods.some((m) => m.id === pagePlugin(t.id)))
  tabs.splice(
    tabs.findIndex((t) => t.id === 'logs'),
    0,
    ...extTabs,
    ...instanceTabs,
  )
  const newAdapter =
    String(tab).startsWith('new-bot:') &&
    mods.find((m) => m.id === tab.slice(8) && m.kind === 'adapter')
  if (newAdapter) tabs.push({ id: tab, label: newAdapter.name, navGroup: 'adapters' })
  const pageTabs = (boot.pages || [])
    .filter((p) =>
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
  const curTab = tabs.find((t) => t.id === navTabId) || tabs[0]
  const pageId = commandEditName || debugRoute ? tab : curTab.id
  const pageMod = mods.find(
    (m) => m.id === (curTab.page?.moduleId || curTab.ext || pagePlugin(curTab.id)),
  )
  const pageSupportsBotScope = supportsAdapterScope(pageMod, curTab.instance)
  const pageScopeOptions = pageSupportsBotScope
    ? collectBotScopeOptions(st, draft, pageMod.id, pendingBotScopes[pageMod.id] || [])
    : []
  const selectedBotScopeKey = pageSupportsBotScope ? botScopes[pageMod.id] || '' : ''
  const activeBotScope = pageSupportsBotScope
    ? pageScopeOptions.find((opt) => opt.key === selectedBotScopeKey) || null
    : null
  const activeBotOverrideCount = activeBotScope
    ? Object.keys(draft.botOverrides?.[pageMod.id]?.[activeBotScope.key]?.config || {}).length
    : 0
  const onSelectBotScope = (key: string) => {
    if (!pageMod) return
    setBotScopes((prev) => ({ ...prev, [pageMod.id]: key }))
  }
  const onAddBotScope = (opt: BotScopeOption) => {
    if (!pageMod) return
    setPendingBotScopes((prev) => {
      const list = prev[pageMod.id] || []
      return list.includes(opt.key) ? prev : { ...prev, [pageMod.id]: [...list, opt.key] }
    })
    setBotScopes((prev) => ({ ...prev, [pageMod.id]: opt.key }))
  }
  const onRemoveBotScope = (key: string) => {
    if (!pageMod) return
    setPendingBotScopes((prev) => {
      const list = (prev[pageMod.id] || []).filter((item) => item !== key)
      if (list.length === (prev[pageMod.id] || []).length) return prev
      const next = { ...prev }
      if (list.length) next[pageMod.id] = list
      else delete next[pageMod.id]
      return next
    })
    setBotScopes((prev) => (prev[pageMod.id] === key ? { ...prev, [pageMod.id]: '' } : prev))
    setD((previous) => {
      const prevOverrides = { ...(previous.botOverrides || {}) }
      const prevPlugin = { ...(prevOverrides[pageMod.id] || {}) }
      if (!Object.hasOwn(prevPlugin, key)) return previous
      delete prevPlugin[key]
      if (Object.keys(prevPlugin).length) prevOverrides[pageMod.id] = prevPlugin
      else delete prevOverrides[pageMod.id]
      return { ...previous, botOverrides: prevOverrides }
    })
  }
  const scopedPageDraft =
    activeBotScope && !curTab.ext ? buildScopedDraft(draft, pageMod.id, activeBotScope) : draft
  const scopedPageSt =
    activeBotScope && !curTab.ext
      ? {
          ...st,
          config: buildScopedDraft(st.config, pageMod.id, activeBotScope),
        }
      : st
  const scopedPageSetDraft =
    activeBotScope && !curTab.ext
      ? (updater: any) =>
          setD((current) => {
            const nextScoped =
              typeof updater === 'function'
                ? updater(buildScopedDraft(current, pageMod.id, activeBotScope))
                : updater
            return applyScopedDraftUpdate(current, nextScoped, pageMod.id, activeBotScope)
          })
      : setD
  const pageViewProps =
    activeBotScope && !curTab.ext
      ? {
          ...props,
          st: scopedPageSt,
          draft: scopedPageDraft,
          setDraft: scopedPageSetDraft,
        }
      : props
  const baseFieldDefaults = {
    ...defaultsRef.current,
    ext: Object.fromEntries(mods.map((m) => [m.id, m.defaults])),
  }
  const pageFieldDefaults =
    activeBotScope && !curTab.ext
      ? buildScopedFieldDefaults(baseFieldDefaults, draft, pageMod.id, activeBotScope)
      : baseFieldDefaults
  const contributions = curTab.instance
    ? pageMod?.instances?.find((row) => row.id === curTab.instance)
    : pageMod
  const pageConnection =
    pageMod?.kind === 'adapter' &&
    st.connections?.find((row) => row.instanceId === curTab.id.slice(4))
  const selectedInstance =
    curTab.instance && cfg.ext?.[pageMod?.id]?.instances?.find((row) => row.id === curTab.instance)
  const disabledPage =
    pageMod &&
    (!pluginEnabled(pageMod) ||
      (!curTab.instance && pageMod.kind === 'adapter' && pageMod.baseEnabled === false) ||
      selectedInstance?.enabled === false)
  const activeStartFailure = (() => {
    if (!startFailure || !pageMod || startFailure.modId !== pageMod.id) return null
    if (startFailure.instance && startFailure.instance !== curTab.instance) return null
    if (!disabledPage) return null
    if (pageMod.id === 'imagegen' || pageMod.settings?.length) {
      const missing = startupMissing(pageMod, curTab.instance, draft, draftBaseRef.current || cfg)
      if (!missing.length) return null
    }
    return startFailure
  })()
  const topStartupFailure =
    activeStartFailure?.message ||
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
    const id = t.page ? t.id : pagePlugin(t.id) || t.id
    const alias = Object.hasOwn(aliases, id) && aliases[id].trim()
    const title = alias || (t.ext && routeOf(t.ext) ? t.label + '设置' : t.label)
    return {
      ...t,
      pageTitle: title,
      navLabel: alias || t.sidebarLabel || title,
    }
  })
  const selected = navTabs.find((t) => t.id === curTab.id)!
  const pageTitle = commandEditName
    ? '指令管理 · ' + commandEditName
    : debugRoute
      ? '工具调试 · ' + debugRoute[3]
      : selected.pageTitle
  const showCrumbTitle = curTab.page || ['overview', 'market'].includes(pageId)
  const group =
    selected.page ||
    ['overview', 'global', 'archive', 'logs', 'database'].includes(selected.id)
      ? { label: '工作台' }
      : navGroupOf(selected)
  const voiceExtensions =
    curTab.id === 'voice' ? mods.filter((m) => hasUi(m) && tabOf(m) === 'voice') : []
  const PageView: React.ComponentType<any> = newAdapter
    ? NewBot
    : debugRoute
      ? ToolDebug
      : commandEditName
        ? CommandEditor
        : curTab.page
          ? PluginPageFrame
          : curTab.ext
            ? ExtPage
            : nativePages[curTab.id] || Overview

  const TAB_KEYS = {
    access: ['inboundAccess'],
    character: ['personaLook'],
    connect: ['workspaceDir'],
    global: [
      'model',
      'modelConfirmed',
      'commandPrefixes',
      'middlewareAfterCommand',
      'github',
      'owners',
      'ownerLevel',
      'permissions',
      'delegatedFiles',
      'notice',
      'approvalTimeoutSec',
      'approvalViaChat',
      'longTasks',
      'subagentBackground',
    ],
    group: ['chatRooms', 'group', 'chat', 'files', 'forward', 'media'],
    model: ['chatModels', 'chatEfforts'],
    voice: ['voice'],
    stickers: ['stickers'],
    imagegen: ['imageGen'],
    video: ['video', 'local'],
    speakup: ['speakUp', 'ext'],
    autotelic: [],
    mood: ['mood', 'memory'],
    song: ['song'],
    local: ['local'],
    browser: ['browser'],
    security: ['security', 'update'],
  }
  const tabDirty = (id) => {
    if (!dirty) return false

    const base = draftBaseRef.current || cfg
    const modules = st?.modules || []
    const defaults = st?.defaults
    const normDraft = canonicalizeConfig(draft, modules, defaults, base)
    const normBase = canonicalizeConfig(base, modules, defaults, base)
    const botOverridesDirty = (pluginId: string | undefined) =>
      Boolean(pluginId) &&
      !settingsEqual(
        normDraft.botOverrides?.[pluginId!] || {},
        normBase.botOverrides?.[pluginId!] || {},
      )
    if (id === 'manage') {
      return !settingsEqual(normDraft.commands || {}, normBase.commands || {})
    }
    if (id === 'meme-wiki' || id === 'module-wish' || id.startsWith('ext:')) {
      const k = id === 'meme-wiki' || id === 'module-wish' ? id : id.slice(4).split('@')[0]
      if (
        k === 'asr' &&
        (!settingsEqual(normDraft.voice?.asr, normBase.voice?.asr) ||
          !settingsEqual(normDraft.voice?.asrApi, normBase.voice?.asrApi))
      ) {
        return true
      }
      return (
        !settingsEqual(normDraft.ext?.[k], normBase.ext?.[k]) ||
        !settingsEqual(normDraft.pluginFilters?.[k] || null, normBase.pluginFilters?.[k] || null) ||
        botOverridesDirty(k)
      )
    }
    const pluginId = pagePlugin(id)
    if (botOverridesDirty(pluginId)) return true
    if (
      pluginId &&
      !settingsEqual(
        normDraft.pluginFilters?.[pluginId] || null,
        normBase.pluginFilters?.[pluginId] || null,
      )
    )
      return true

    if (
      id === 'group' &&
      (!settingsEqual(normDraft.memory?.passiveGroups, normBase.memory?.passiveGroups) ||
        !settingsEqual(normDraft.allow?.groups, normBase.allow?.groups))
    )
      return true

    if (
      id === 'imagegen' &&
      !settingsEqual((normDraft.ext || {})['dsh-image'], (normBase.ext || {})['dsh-image'])
    )
      return true
    return (TAB_KEYS[id] || []).some((k) => !settingsEqual(normDraft[k], normBase[k]))
  }
  const showAppearance = guide === 'appearance' || (guide === 'auto' && !cfg.setupGuideDismissed)
  const checkMigration = showAppearance || guide === 'tour' || guide === 'migration'
  const showTour = guide === 'tour'
  const accountCards = pageId === 'overview' && (
    <AccountCards
      rows={enabledAccounts}
      onAdd={() =>
        st.connections?.some((row) => row.instanceId !== sandboxAdapterId)
          ? go('bots')
          : setGuide('open')
      }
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

  const toggleRuntime = (key: 'enabled' | 'debug', v: boolean) =>
    key === 'enabled' ? quickToggle('enabled', v) : toggleRun('debug', v)
  const isSandboxPage = Boolean(curTab.page && isLocalSandboxPage(curTab.page))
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
        if (
          !pluginEnabled(mod) ||
          (!t.instance && mod.kind === 'adapter' && mod.baseEnabled === false) ||
          saved?.enabled === false ||
          account?.stage === 'disabled'
        )
          return dot('off', '已停用')
        const item = instance || mod
        if (item.error) return dot('error', item.error)
        if (account) {
          if (account.status === 'online') return dot('ready', '已连接')
          if (account.stage === 'connecting') return dot('pending', '正在连接')
          return dot('error', account.reason || '未连接')
        }
        if (item.serviceState === 'testing') return dot('pending', '正在检测服务')
        if (item.serviceState === 'failed') return dot('error', item.serviceError || '服务检测失败')
        if (item.serviceState === 'configured' || item.serviceState === 'untested')
          return dot(
            item.running ? 'unknown' : 'error',
            item.running ? '尚无实际调用结果' : '已启用，尚未运行',
          )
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
      data-scheme={resolvedKey(appearance, systemDark, boot?.themes)}
      data-accent={appearance.accent}
      data-saved={savedAt && !dirty ? '' : undefined}
      data-sandbox={isSandboxPage ? '' : undefined}
      data-reduced-motion={appearance.reducedMotion ? '' : undefined}
    >
      {boot?.themes && <style>{Object.entries(boot.themes).map(paletteCss).join('\n')}</style>}
      {checkMigration && (
        <WelcomeMigration
          visible={guide === 'migration'}
          next={() => closeGuide(false)}
          refresh={reloadAccounts}
        />
      )}
      {showAppearance && (
        <WelcomeAppearance
          appearance={appearance}
          changeAppearance={changeAppearance}
          systemDark={systemDark}
          extraThemes={boot?.themes || {}}
          next={() => setGuide('tour')}
          close={() => setGuide('migration')}
        />
      )}
      {showTour && (
        <LayoutTour
          step={tourStep}
          page={tab}
          dirty={dirty}
          setStep={async (next) => {
            if (tourSection(next) === 'content' && !(await go('global'))) return
            setTourStep(next)
          }}
          close={() => setGuide('migration')}
          connect={async () => {
            if (await go('bots')) setGuide('migration')
          }}
        />
      )}
      {guide === 'open' && (
        <WelcomeGuide
          st={st}
          go={go}
          toast={toast}
          reloadAccounts={reloadAccounts}
          close={closeGuide}
        />
      )}
      <PanelLayout
        navigation={
          <NavBar
            tour={showTour ? tourSection(tourStep) : null}
            tabs={navTabs}
            cur={selected}
            go={go}
            mods={mods}
            rename={rename}
            toast={toast}
            onlineLabel={
              rows.length ? online.length + ' / ' + rows.length + ' 个实例在线' : '暂无启用的实例'
            }
            runtimeStatus={<RuntimeStatus rows={rows} toast={toast} />}
            mood={!cfg.enabled ? 'sleep' : !conn ? 'worried' : ''}
            remove={async (m) => {
              if (dirty) return toast('请先保存或撤销当前更改', 'err')
              const instance = m.instance ? m.id + '@' + m.instance : m.id
              if (!(await confirmAction('删除适配器实例 ' + instance + ' 并断开这个机器人？')))
                return
              const result = await post('/panel/connect/remove', { instance })
              if (!result.ok) return toast(result.message, 'err')
              await reload()
              await loadConfigDraft()
              go('bots')
              toast('机器人已移除', 'ok')
            }}
            add={async (m) => {
              if (dirty) return toast('请先保存或撤销当前更改', 'err')
              const result = await post('/modules/instance/copy', {
                id: m.id,
                instance: m.instance,
              })
              if (!result.ok) return toast(result.message, 'err')
              await reload()
              await loadConfigDraft()
              go('ext:' + m.id + '@' + result.instance)
            }}
            mark={renderTabMark}
          />
        }
      >
        {dirty && (
          <div className="ab-savebar-anchor">
            <div className="ab-savebar" role="region" aria-label="未保存的更改">
              <span className="msg">有改动还没保存</span>
              <span className="ab-muted ab-small">
                <span className="ab-kbd">Ctrl</span>
                {' + '}
                <span className="ab-kbd">S</span>
              </span>
              <Btn kind="ghost" onClick={discardDraft}>
                撤销
              </Btn>
              <Btn kind="primary" onClick={() => save()}>
                保存设置
              </Btn>
            </div>
          </div>
        )}
        <div className="ab-topbar">
          <nav className="ab-crumbs" aria-label="位置">
            {group && <span>{group.label}</span>}
            {group && showCrumbTitle && <span aria-hidden>›</span>}

            <b aria-current="page" className={showCrumbTitle ? undefined : 'v2-sr'}>
              {pageTitle}
            </b>
          </nav>
          <div className="ab-spacer" />
          {curTab.id !== 'global' ? null : (
            <Fragment>
              <span className="ab-topbar-state">
                <i className={cx('ab-dot', status.cls)} />
                {status.text}
              </span>
              <label className="ab-switch-row">
                <span>机器人总开关</span>
                <Switch
                  title="机器人总开关"
                  on={cfg.enabled}
                  onChange={(v) => quickToggle('enabled', v)}
                />
              </label>
            </Fragment>
          )}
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
              'video',
              'local',
              'group',
              'speakup',
              'meme-wiki',
              'module-wish',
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
          {!curTab.page && curTab.id !== 'market' && (
            <div className="ab-view-heading">
              <h2 className="ab-view-title">
                {debugRoute ? (
                  <>
                    工具调试<span className="ab-debug-separator"> · </span>
                    <span className="ab-debug-name">{debugRoute[3]}</span>
                  </>
                ) : (
                  pageTitle
                )}
              </h2>
              {pageMod && (
                <PluginControls
                  key={pageMod.id}
                  mod={pageMod}
                  instance={curTab.instance}
                  {...props}
                  botScopeOptions={pageScopeOptions}
                  botScopeKey={selectedBotScopeKey}
                  onSelectBotScope={onSelectBotScope}
                  onAddBotScope={onAddBotScope}
                  onRemoveBotScope={onRemoveBotScope}
                />
              )}
            </div>
          )}
          {!curTab.page && !commandEditName && !debugRoute && (
            <div className="ab-capabilities">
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
            </div>
          )}
          {!curTab.page && startingAdapter !== pageMod?.id && disabledPage && (
            <p className="ab-note ab-service-off" role="status">
              插件已停用。配置可以先保存，启用后生效。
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
          {!curTab.page &&
            curTab.id !== 'database' &&
            !disabledPage &&
            !contributions?.configError &&
            contributions?.serviceState &&
            !(contributions.serviceState === 'failed' && !contributions.running) && (
              <p
                className={cx(
                  'ab-note',
                  contributions?.serviceState === 'ready'
                    ? 'ab-service-ready'
                    : contributions?.serviceState === 'failed' || !contributions?.running
                      ? 'err'
                      : contributions?.serviceState === 'testing'
                        ? 'warn ab-service-testing'
                        : 'warn',
                )}
                role="status"
              >
                {contributions?.serviceState === 'testing'
                  ? '正在检测服务…'
                  : contributions?.serviceState === 'ready'
                    ? '✓ 最近一次服务调用成功。'
                    : contributions?.serviceState === 'failed'
                      ? (contributions.running ? '服务检测失败。' : '插件启动失败。') +
                        (contributions.serviceError || contributions.error || '')
                      : contributions?.serviceState === 'configured'
                        ? '本地检查通过，尚未验证实际调用。'
                        : contributions.running
                          ? '插件已启动，等待首次调用或手动测试。'
                          : '插件已启用，尚未运行。'}
              </p>
            )}
          {!curTab.page && pageSupportsBotScope && (
            <AdapterScopeStrip
              options={pageScopeOptions}
              selectedKey={selectedBotScopeKey}
              overrideCount={activeBotOverrideCount}
              onSelect={onSelectBotScope}
              onAdd={onAddBotScope}
              onRemove={onRemoveBotScope}
            />
          )}
          {!curTab.page && !curTab.instance && pageMod?.supportsFilter && (
            <PluginFilterCard
              moduleId={pageMod.id}
              value={draft.pluginFilters?.[pageMod.id]}
              onChange={(nextFilter) =>
                setDraft((previous) => {
                  const prevFilters = { ...(previous.pluginFilters || {}) }
                  if (nextFilter) prevFilters[pageMod.id] = nextFilter
                  else delete prevFilters[pageMod.id]
                  return { ...previous, pluginFilters: prevFilters }
                })
              }
            />
          )}
          {!curTab.page && (pageMod || newAdapter)?.usage && (
            <PluginUsage
              usage={(pageMod || newAdapter).usage}
              extra={
                pageMod?.id === 'adapter-onebot-notrainmeow' ? (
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
          )}
          <FieldDefaults.Provider value={pageFieldDefaults}>
            <FieldSaved.Provider value={scopedPageSt.config}>
              <TabBoundary onHome={() => go('overview')}>
                <PageView
                  {...pageViewProps}
                  triggerFieldSpotlight={triggerFieldSpotlight}
                  debugRoute={debugRoute}
                  name={commandEditName || undefined}
                  returnTab={commandReturnTab || undefined}
                  initialManageTab={manageEntry.current}
                  onSelectCommand={(cmdName) => {
                    setCommandReturnTab(curTab.id)
                    go('cmd:' + cmdName)
                  }}
                  navTabs={navTabs}
                  markTab={renderTabMark}
                  activeBotScope={activeBotScope}
                  lastSyncAt={lastSyncAt}
                  onAddBot={() =>
                    st.connections?.some((row) => row.instanceId !== sandboxAdapterId)
                      ? go('bots')
                      : setGuide('open')
                  }
                  openLayoutTour={() => {
                    setTourStep(0)
                    setGuide('appearance')
                  }}
                  accountCards={accountCards}
                  toggleRuntime={toggleRuntime}
                  runState={status}
                  appearance={appearance}
                  systemDark={systemDark}
                  changeAppearance={changeAppearance}
                  reloadAccounts={reloadAccounts}
                  adapterId={newAdapter?.id}
                  instance={curTab.instance}
                  page={curTab.page}
                  mod={curTab.ext}
                  extensions={voiceExtensions}
                />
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
      {toastMsg ? (
        <div className={cx('ab-toast', toastMsg.kind)} role="status">
          {toastMsg.text}
        </div>
      ) : null}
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
