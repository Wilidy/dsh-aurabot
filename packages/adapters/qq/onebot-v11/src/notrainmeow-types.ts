import { type ChildProcess } from 'node:child_process'

export const NOTRAINMEOW_REPO_URL = 'https://rainmeow.de/slowsnowwww/NotRainMeow'
const releases = 'https://rainmeow.de/api/v1/repos/slowsnowwww/NotRainMeow/releases'
export const NOTRAINMEOW_RELEASES_API = releases + '?limit=5'
export const NOTRAINMEOW_LATEST_API = releases + '/latest'
export const NOTRAINMEOW_MIN_NODE = '24.0.0'
export const NOTRAINMEOW_DEV_PASSWORD = 'notrainmeow-dev'
export const NOTRAINMEOW_DEFAULT_WS_NAME = 'aurabot'
export interface NotRainMeowEnvCheck {
  id: string
  label: string
  ok: boolean
  detail: string
  fatal: boolean
}

export interface NotRainMeowEnvReport {
  ok: boolean
  installed: boolean
  running: boolean
  platform: string
  arch: string
  nodeVersion: string
  runtimeDir: string
  checks: NotRainMeowEnvCheck[]
  message: string
}

export interface NotRainMeowRelease {
  tag: string
  name: string
  assetName: string
  downloadUrl: string
  size: number
}

export interface NotRainMeowProcessInfo {
  pid: number
  name: string
  path: string
  injected: boolean
  connected: boolean
  loggedIn: boolean
  uin: string
  nickname: string
  avatarUrl: string
  status: string
  error: string
  qrPicture: string
}

export interface NotRainMeowConflict {
  kind: 'pmhq' | 'snowluma'
  name: string
  pid: number
  detail: string
}

export interface NotRainMeowStatusSnapshot {
  phase: 'idle' | 'downloading' | 'extracting' | 'starting' | 'ready' | 'cancelled' | 'failed'
  stage: string
  progress: number
  downloadedBytes: number
  totalBytes: number
  version: string
  error: string
  webuiUrl: string
  webuiToken: string
  qqDetected: boolean
  processes: NotRainMeowProcessInfo[]
  conflicts: NotRainMeowConflict[]
  env: NotRainMeowEnvReport
}

export interface NotRainMeowInjectResult {
  pid: number
  uin: string
  nickname: string
  wsUrl: string
  wsToken: string
  process: NotRainMeowProcessInfo
}

export interface NotRainMeowLogger {
  info?: (...args: unknown[]) => void
  warn?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
  debug?: (...args: unknown[]) => void
}

export interface DaemonMeta {
  tag?: string
  assetName?: string
  installedAt?: number
  webuiPort?: number
  initializedUins?: string[]
}

export interface ActiveDaemon {
  child: ChildProcess
  port: number
  url: string
  token: string
  runtimeDir: string
  stopping: boolean
  exited: boolean
  exitCode: number | null
  logs: string[]
}

export const MAX_ZIP_BYTES = 512 * 1024 * 1024
