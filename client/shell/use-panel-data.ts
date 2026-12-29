import { consoleState } from '../core/console-view.ts'
import { watchServiceHealth } from './service-health.ts'
import { askDialog } from '../core/ui/dialog.ts'
import { useState, useEffect, useRef, useCallback, useMemo } from '../core/ui/react.ts'
import { openV1 } from './V1Rollback.tsx'
import { get, clone, sharedPanelGet } from '../core/api/api.ts'

export function usePanelData(tab, toast) {
  const [snapshot, setSt] = useState(null)
  const st = useMemo(() => consoleState(snapshot), [snapshot])
  const [err, setErr] = useState('')
  const [draft, setDraft] = useState(null)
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

  const [boot, setBoot] = useState(null)
  const [bootErr, setBootErr] = useState(null)
  const [ready, setReady] = useState(false)
  const [lastSyncAt, setLastSyncAt] = useState(0)
  const dirtyRef = useRef(false)
  const defaultsRef = useRef({})
  const draftBaseRef = useRef(null)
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
      if (r.storageSetup) {
        setBootErr(null)
        return
      }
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

  return {
    st, setSt, draft, setDraft, boot, setBoot, bootErr, ready, lastSyncAt, retryRef,
    dirtyRef, defaultsRef, draftBaseRef, draftSnapRef, configRevRef, bootRef, backupPreview,
    reload, loadConfigDraft,
  }
}
