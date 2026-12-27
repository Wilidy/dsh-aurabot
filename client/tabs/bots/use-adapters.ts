import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { get } from '../../core/api/api.ts'

interface Field {
  key: string
  type: string
  label?: string
  hint?: string
  hidden?: boolean
  required?: boolean
  default?: unknown
}
export interface Adapter {
  id: string
  name: string
  platforms: string[]
  reusable: boolean
  fields: Field[]
  settings: Record<string, any>
}
interface Connection {
  instance: string
  instanceScoped?: boolean
  platform: string
  id: string
  selfId: string
  status: string
  reason?: string
  adapterEnabled?: boolean
}

export const defaults = (fields: Field[]) =>
  Object.fromEntries(fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]))

export function useAdapters(poll = true) {
  const [data, setData] = useState(
    null as {
      adapters: Adapter[]
      connections: Connection[]
      owners: any[]
    } | null,
  )
  const [error, setError] = useState('')
  const lastSnap = useRef('')
  const pending = useRef(null as AbortController | null)
  const load = async (force = false) => {
    if (!force && (document.hidden || pending.current)) return
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    const timeout = setTimeout(() => request.abort(), 12000)
    const r = await get('/panel/adapters', request.signal).finally(() => clearTimeout(timeout))
    if (pending.current !== request) return
    pending.current = null
    if (request.signal.aborted) return setError('读取适配器超时，请重试')
    if (r.ok === false) return setError(String(r.message || '读不到适配器列表'))
    setError('')
    const next = {
      adapters: r.adapters || [],
      connections: r.connections || [],
      owners: r.owners || [],
    }
    const snap = JSON.stringify(next)
    if (force || snap !== lastSnap.current) {
      lastSnap.current = snap
      setData(next)
    }
  }
  useEffect(() => {
    void load(true)
    const timer = poll ? setInterval(() => load(false), 4000) : undefined
    return () => {
      clearInterval(timer)
      pending.current?.abort()
      pending.current = null
    }
  }, [poll])
  return { data, error, load: () => load(true) }
}
