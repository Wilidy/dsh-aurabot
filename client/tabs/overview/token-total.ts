import { getCached } from '../../core/api/api.ts'

const listeners = new Set<() => void>()
export function notifyUsageChanged() {
  for (const refresh of listeners) refresh()
}

export function watchTokenTotal(update: (total: number) => void) {
  if (typeof document === 'undefined') return
  let live = true, pending = false, dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule() {
    dirty = true
    if (!timer && !pending && !document.hidden) timer = setTimeout(() => {
      timer = undefined
      void read()
    }, 700)
  }
  async function read() {
    if (pending || document.hidden) return
    pending = true
    const force = dirty
    dirty = false
    try {
      const result = await getCached('/usage?range=7', force)
      const total = result?.ranges?.all?.totalTokens
      if (live && Number.isFinite(total)) update(total)
    } finally {
      pending = false
      if (live && dirty) schedule()
    }
  }

  listeners.add(schedule)
  void read()
  const poll = setInterval(read, 60000)
  document.addEventListener('visibilitychange', read)
  return () => {
    live = false
    listeners.delete(schedule)
    clearTimeout(timer)
    clearInterval(poll)
    document.removeEventListener('visibilitychange', read)
  }
}
