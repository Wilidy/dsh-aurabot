import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { dataDir } from '../../../../../src/core/store/index.ts'
import { NOTRAINMEOW_MIN_NODE, type DaemonMeta } from './notrainmeow-types.ts'

const WEBUI_TOKEN_BOOTSTRAP_MARKER = 'data-aurabot-token-bootstrap="1"'
const WEBUI_TOKEN_BOOTSTRAP_SCRIPT =
  '<script data-aurabot-token-bootstrap="1">(function(){try{var u=new URL(location.href);var t=u.searchParams.get("token")||new URLSearchParams(u.hash.replace(/^#/,"")).get("token");if(t){localStorage.setItem("notrainmeow_token",t);u.searchParams.delete("token");if(u.hash&&u.hash.indexOf("token=")>=0)u.hash="";history.replaceState(null,"",u.pathname+u.search+u.hash);}}catch(_e){}})();</script>'

export function qqAvatarUrl(uin: string): string {
  const clean = String(uin || '').trim()
  return /^\d{5,13}$/.test(clean) ? `https://q1.qlogo.cn/g?b=qq&nk=${clean}&s=100` : ''
}

export function notRainMeowWebuiLink(baseUrl: string, token: string): string {
  const cleanBase = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '')
  if (!cleanBase) return ''
  const cleanToken = String(token || '').trim()
  return cleanToken ? `${cleanBase}/?token=${encodeURIComponent(cleanToken)}` : cleanBase
}

export function ensureNotRainMeowWebuiTokenBootstrap(runtimeDir: string): boolean {
  const htmlPath = join(runtimeDir, 'client', 'index.html')
  if (!existsSync(htmlPath)) return false
  try {
    const raw = readFileSync(htmlPath, 'utf8')
    if (raw.includes(WEBUI_TOKEN_BOOTSTRAP_MARKER)) return true
    const idx = raw.indexOf('<script type="module"')
    const patched =
      idx >= 0
        ? raw.slice(0, idx) + WEBUI_TOKEN_BOOTSTRAP_SCRIPT + '\n' + raw.slice(idx)
        : raw.replace('</head>', `${WEBUI_TOKEN_BOOTSTRAP_SCRIPT}\n</head>`)
    if (patched !== raw) writeFileSync(htmlPath, patched, 'utf8')
    return true
  } catch {
    return false
  }
}

export function compareSemver(a: string, b: string): number {
  const parse = (value: string) =>
    String(value || '')
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

export function notRainMeowRootDir(baseDir?: string): string {
  return baseDir ? resolve(baseDir) : dataDir('notrainmeow')
}

export function notRainMeowRuntimeDir(baseDir?: string): string {
  return join(notRainMeowRootDir(baseDir), 'runtime')
}

export function notRainMeowMetaPath(baseDir?: string): string {
  return join(notRainMeowRootDir(baseDir), 'meta.json')
}

export function isNotRainMeowInstalled(baseDir?: string): boolean {
  const runtimeDir = notRainMeowRuntimeDir(baseDir)
  return existsSync(join(runtimeDir, 'index.mjs'))
}

export function readMeta(baseDir?: string): DaemonMeta {
  const file = notRainMeowMetaPath(baseDir)
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as DaemonMeta
  } catch {
    return {}
  }
}

export function writeMeta(patch: DaemonMeta, baseDir?: string) {
  const root = notRainMeowRootDir(baseDir)
  mkdirSync(root, { recursive: true })
  const merged = { ...readMeta(baseDir), ...patch }
  writeFileSync(notRainMeowMetaPath(baseDir), JSON.stringify(merged, null, 2), 'utf8')
}

export function resolveSystemNode(): { binary: string; version: string } {
  const isElectron = Boolean((process.versions as Record<string, string | undefined>).electron)
  if (
    !isElectron &&
    process.execPath &&
    compareSemver(process.versions.node, NOTRAINMEOW_MIN_NODE) >= 0
  ) {
    return { binary: process.execPath, version: process.versions.node }
  }
  const probe = spawnSync(process.platform === 'win32' ? 'node.exe' : 'node', ['-v'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
  })
  if (probe.status === 0 && probe.stdout) {
    const version = probe.stdout.trim().replace(/^v/i, '')
    const whereCmd = process.platform === 'win32' ? 'where.exe' : 'which'
    const loc = spawnSync(whereCmd, ['node'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
    })
    const first =
      loc.status === 0
        ? loc.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean)
        : ''
    return { binary: first || 'node', version }
  }
  return {
    binary: process.execPath || 'node',
    version: process.versions.node || '0.0.0',
  }
}
