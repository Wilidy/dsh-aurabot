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
  const load = async (force = false) => {
    if (!force && document.hidden) return
    const r = await get('/panel/adapters')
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
    load(true)
    if (!poll) return
    const timer = setInterval(() => load(false), 4000)
    return () => clearInterval(timer)
  }, [poll])
  return { data, error, load: () => load(true) }
}
