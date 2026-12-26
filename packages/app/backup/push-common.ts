import { spawn } from 'node:child_process'

export interface PushHooks {
  spawn: typeof spawn | null
  fetch: typeof fetch | null
  splitMax: number | null
}

export const pushHooks: PushHooks = { spawn: null, fetch: null, splitMax: null }

export function redact(text, token) {
  const s = String(text ?? '')
  if (!token) return s
  return s.split(token).join('***')
}

export function prunePlan(dirs, keep) {
  const valid = dirs
    .filter((d) => /^aurabot-backup-\d{8}-\d{4}$/.test(d))
    .sort()
    .reverse()
  const n = Math.max(1, keep)
  return { keep: valid.slice(0, n), drop: valid.slice(n) }
}

export type LogSink = (entry: { out?: string; err?: string; code?: number }) => void

export interface RepoRef {
  owner: string
  repo: string
  branch?: string
}

export interface PushTarget extends RepoRef {
  provider?: string
  token?: string
  keep?: number
  autoCreate?: boolean
  forceOverwrite?: boolean
  webdav?: {
    url?: string
    username?: string
    password?: string

    configOnly?: boolean
  }
}
