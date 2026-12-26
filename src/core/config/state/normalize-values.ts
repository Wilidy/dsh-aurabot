import { isObj } from './shared.ts'

export const BIG = 1e6
export const num = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}
export const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d)
export const headerLines = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((x) => String(x ?? '')).join('\n')
  if (isObj(v))
    return Object.entries(v)
      .map(([k, x]) => `${k}: ${x ?? ''}`)
      .join('\n')
  return v == null ? '' : String(v)
}

export const bodyText = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (isObj(v) || Array.isArray(v)) return JSON.stringify(v, null, 2)
  return v == null ? '' : String(v)
}
