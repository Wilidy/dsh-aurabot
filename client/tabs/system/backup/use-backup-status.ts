import { get } from '../../../core/api/api.ts'
import { useEffect, useRef } from '../../../core/ui/react.ts'

// 手动刷新可以取代旧请求，定时刷新只在上一个请求结束后启动。
export function useBackupStatus(path, running, delay, apply) {
  const active = useRef(null)
  const mounted = useRef(false)
  const load = async (hydrate = false) => {
    if (!mounted.current) return
    active.current?.controller?.abort()
    const request = { controller: typeof AbortController === 'function' ? new AbortController() : undefined }
    active.current = request
    try {
      const state = await get(path, request.controller?.signal)
      if (active.current !== request) return
      apply(state, hydrate)
      return !!state?.ok
    } finally {
      if (active.current === request) active.current = null
    }
  }

  useEffect(() => {
    mounted.current = true
    void load(true)
    return () => {
      mounted.current = false
      active.current?.controller?.abort()
      active.current = null
    }
  }, [])

  useEffect(() => {
    if (!running) return
    let stopped = false
    let interval = delay
    let timer = setTimeout(poll, interval)
    async function poll() {
      if (stopped) return
      if (!active.current) {
        const ok = await load()
        interval = ok === false ? Math.min(10000, interval * 2) : delay
      }
      if (!stopped) timer = setTimeout(poll, interval)
    }
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [running, delay])
  return load
}
