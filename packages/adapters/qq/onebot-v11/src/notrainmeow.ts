import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import dns from 'node:dns'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import {
  GITHUB_MIRRORS,
  customMirrorAddress,
  customMirrorsFor,
  proxyOptions,
  type GithubMirrorOptions,
} from '../../../../../src/core/config/github-mirrors.ts'
import { dataDir } from '../../../../../src/core/store/index.ts'

/** NotRainMeow 的发布站。第一个是现在的主站，后面的是旧域名，作为备选。 */
export const NOTRAINMEOW_HOSTS = ['https://rainmeow.de', 'https://git.snownative.dpdns.org']
const NOTRAINMEOW_REPO_PATH = '/slowsnowwww/NotRainMeow'
export const NOTRAINMEOW_REPO_URL = NOTRAINMEOW_HOSTS[0] + NOTRAINMEOW_REPO_PATH
export const NOTRAINMEOW_RELEASES_API =
  NOTRAINMEOW_HOSTS[0] + '/api/v1/repos/slowsnowwww/NotRainMeow/releases?limit=5'
/** 主站没有回应时，隔多久再并行试下一个来源。 */
const SOURCE_STAGGER_MS = 2000
export const NOTRAINMEOW_MIN_NODE = '24.0.0'
export const NOTRAINMEOW_DEV_PASSWORD = 'notrainmeow-dev'
export const NOTRAINMEOW_DEFAULT_WS_NAME = 'aurabot'
const DIRECT_HEADSTART_MS = 2500
const DIRECT_STALL_CHECK_MS = 3500
const DIRECT_MIN_BYTES_PER_SEC = 64 * 1024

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

interface DaemonMeta {
  tag?: string
  assetName?: string
  installedAt?: number
  webuiPort?: number
  initializedUins?: string[]
}

interface ActiveDaemon {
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

const MAX_ZIP_BYTES = 512 * 1024 * 1024

let daemonSingleton: ActiveDaemon | null = null
let daemonStartPromise: Promise<ActiveDaemon> | null = null
let exitHooksInstalled = false
let pidUinCache: { at: number; map: Map<number, string> } | null = null
let conflictCache: { at: number; list: NotRainMeowConflict[] } | null = null
const activeRuntimeKeys = new Set<string>()
let pendingStopTimer: ReturnType<typeof setTimeout> | null = null

export function retainNotRainMeowRuntime(key: string): number {
  if (pendingStopTimer) {
    clearTimeout(pendingStopTimer)
    pendingStopTimer = null
  }
  if (key) activeRuntimeKeys.add(key)
  return activeRuntimeKeys.size
}

export function releaseNotRainMeowRuntime(key: string, opts?: { immediate?: boolean }): boolean {
  if (key) activeRuntimeKeys.delete(key)
  if (activeRuntimeKeys.size === 0) {
    if (pendingStopTimer) {
      clearTimeout(pendingStopTimer)
      pendingStopTimer = null
    }
    if (opts?.immediate) {
      stopNotRainMeowDaemon()
    } else {
      pendingStopTimer = setTimeout(() => {
        pendingStopTimer = null
        if (activeRuntimeKeys.size === 0) stopNotRainMeowDaemon()
      }, 1500)
      pendingStopTimer.unref?.()
    }
    return true
  }
  return false
}

export function activeNotRainMeowRuntimeCount(): number {
  return activeRuntimeKeys.size
}

export function stopNotRainMeowDaemonIfIdle(): boolean {
  if (activeRuntimeKeys.size > 0) return false
  stopNotRainMeowDaemon()
  return true
}

export function findConflictingProcesses(
  rows: Array<{ pid: number; name: string; commandLine?: string }>,
  opts?: { runtimeDir?: string; ignorePids?: number[] },
): NotRainMeowConflict[] {
  const ignored = new Set<number>([process.pid, ...(opts?.ignorePids || [])])
  const runtimeNorm = opts?.runtimeDir ? opts.runtimeDir.replace(/\\/g, '/').toLowerCase() : ''
  const out: NotRainMeowConflict[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const pid = Number(row.pid)
    if (!Number.isFinite(pid) || pid <= 0 || ignored.has(pid)) continue
    const name = String(row.name || '').trim()
    const lowerName = name.toLowerCase()
    const cmd = String(row.commandLine || '')
    const lowerCmd = cmd.replace(/\\/g, '/').toLowerCase()
    if (
      lowerName === 'pwsh.exe' ||
      lowerName === 'powershell.exe' ||
      lowerName === 'cmd.exe' ||
      lowerName === 'conhost.exe'
    ) {
      continue
    }
    if (runtimeNorm && lowerCmd.includes(runtimeNorm)) continue
    if (lowerCmd.includes('/notrainmeow/runtime')) continue
    const isPmhq =
      /^pmhq(\.exe)?$/i.test(lowerName) ||
      /^llbot(\.exe)?$/i.test(lowerName) ||
      /^llonebot(\.exe)?$/i.test(lowerName) ||
      (/\bnode(\.exe)?$/i.test(lowerName) &&
        (/(^|[\s"'/])llbot\.js([\s"']|$)/i.test(lowerCmd) ||
          /--pmhq-port\b/i.test(lowerCmd) ||
          /\/llonebot[^/\s]*\//i.test(lowerCmd)))
    if (isPmhq) {
      const key = `pmhq:${pid}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push({
          kind: 'pmhq',
          name: name || 'pmhq',
          pid,
          detail: `${name || 'pmhq'}（PID ${pid}）`,
        })
      }
      continue
    }
    const isSnowLuma =
      /^snowluma(\.exe)?$/i.test(lowerName) ||
      (/\bnode(\.exe)?$/i.test(lowerName) &&
        /(\/snowluma\/|snowluma[^/\s]*\.(m?js|cjs))/i.test(lowerCmd))
    if (isSnowLuma) {
      const key = `snowluma:${pid}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push({
          kind: 'snowluma',
          name: name || 'snowluma',
          pid,
          detail: `${name || 'snowluma'}（PID ${pid}）`,
        })
      }
    }
  }
  return out
}

export function detectNotRainMeowConflicts(opts?: {
  baseDir?: string
  runtimeDir?: string
  forceRefresh?: boolean
}): NotRainMeowConflict[] {
  const now = Date.now()
  if (!opts?.forceRefresh && conflictCache && now - conflictCache.at < 2500) {
    return conflictCache.list
  }
  const runtimeDir = opts?.runtimeDir || notRainMeowRuntimeDir(opts?.baseDir)
  const ignorePids = daemonSingleton?.child.pid ? [daemonSingleton.child.pid] : []
  const rows: Array<{ pid: number; name: string; commandLine?: string }> = []
  try {
    if (process.platform === 'win32') {
      const script =
        "Get-CimInstance Win32_Process -Filter \"Name='pmhq.exe' OR Name='llbot.exe' OR Name='llonebot.exe' OR Name='snowluma.exe' OR Name='node.exe'\" | Select-Object @{n='pid';e={$_.ProcessId}},@{n='name';e={$_.Name}},@{n='commandLine';e={$_.CommandLine}} | ConvertTo-Json -Compress"
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 4000,
        },
      )
      if (res.status === 0 && res.stdout && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout.trim())
        const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
        for (const item of list) {
          if (!item || typeof item !== 'object') continue
          rows.push({
            pid: Number((item as any).pid),
            name: String((item as any).name || ''),
            commandLine: String((item as any).commandLine || ''),
          })
        }
      }
    } else {
      const res = spawnSync('ps', ['-eo', 'pid=,comm=,args='], {
        encoding: 'utf8',
        timeout: 4000,
      })
      if (res.status === 0 && res.stdout) {
        for (const raw of res.stdout.split(/\r?\n/)) {
          const match = /^\s*(\d+)\s+(\S+)\s*(.*)$/.exec(raw)
          if (!match) continue
          rows.push({
            pid: Number(match[1]),
            name: match[2],
            commandLine: match[3] || '',
          })
        }
      }
    }
  } catch {}
  const list = findConflictingProcesses(rows, { runtimeDir, ignorePids })
  conflictCache = { at: now, list }
  return list
}

export function formatNotRainMeowConflictError(conflicts: NotRainMeowConflict[]): string {
  const summary = conflicts.map((item) => `${item.name}（PID ${item.pid}）`).join('、')
  return `检测到冲突进程：${summary}。请先退出冲突程序并重启 QQ，或改用手动 OneBot V11。`
}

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

export function currentNotRainMeowWebui(): {
  running: boolean
  url: string
  baseUrl: string
  token: string
} {
  if (!daemonSingleton || daemonSingleton.exited || daemonSingleton.stopping) {
    return { running: false, url: '', baseUrl: '', token: '' }
  }
  return {
    running: true,
    url: notRainMeowWebuiLink(daemonSingleton.url, daemonSingleton.token),
    baseUrl: daemonSingleton.url,
    token: daemonSingleton.token,
  }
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

function probeWindowsQqUinsByKoffi(
  runtimeDir: string,
  candidates: Array<{ uin: string; files: string[] }>,
): Map<number, string> | null {
  const archDir = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64'
  const koffiPath = join(runtimeDir, 'native', 'koffi', archDir, 'koffi.node')
  if (!existsSync(koffiPath) || !candidates.length) return null
  const node = resolveSystemNode()
  const script = [
    'const koffi = require(process.env.AB_KOFFI);',
    'const items = JSON.parse(process.env.AB_ITEMS || "[]");',
    'const rstrtmgr = koffi.load("rstrtmgr.dll");',
    'const FILETIME = koffi.struct("FILETIME", { dwLowDateTime: "uint32", dwHighDateTime: "uint32" });',
    'const RM_UNIQUE_PROCESS = koffi.struct("RM_UNIQUE_PROCESS", { dwProcessId: "int32", ProcessStartTime: FILETIME });',
    'const RM_PROCESS_INFO = koffi.struct("RM_PROCESS_INFO", { Process: RM_UNIQUE_PROCESS, strAppName: koffi.array("uint16", 256), strServiceShortName: koffi.array("uint16", 64), ApplicationType: "int32", AppStatus: "uint32", TSSessionId: "uint32", bRestartable: "int32" });',
    'const RmStartSession = rstrtmgr.func("int __stdcall RmStartSession(_Out_ uint32 *pSessionHandle, uint32 dwSessionFlags, str16 strSessionKey)");',
    'const RmRegisterResources = rstrtmgr.func("int __stdcall RmRegisterResources(uint32 dwSessionHandle, uint32 nFiles, str16 *rgsFileNames, uint32 nApplications, void *rgApplications, uint32 nServices, void *rgsServiceNames)");',
    'const RmGetList = rstrtmgr.func("int __stdcall RmGetList(uint32 dwSessionHandle, _Out_ uint32 *pnProcInfoNeeded, _Inout_ uint32 *pnProcInfo, _Out_ RM_PROCESS_INFO *rgAffectedApps, _Out_ uint32 *lpdwRebootReasons)");',
    'const RmEndSession = rstrtmgr.func("int __stdcall RmEndSession(uint32 dwSessionHandle)");',
    'const out = {};',
    'for (const item of items) {',
    '  for (const file of item.files) {',
    '    const h = [0];',
    '    if (RmStartSession(h, 0, "ab" + item.uin) !== 0) continue;',
    '    let matched = false;',
    '    try {',
    '      if (RmRegisterResources(h[0], 1, [file], 0, null, 0, null) !== 0) continue;',
    '      const needed = [0], count = [0], reasons = [0];',
    '      if (RmGetList(h[0], needed, count, null, reasons) === 234 && needed[0] > 0) {',
    '        const buf = new Array(needed[0]).fill(null).map(() => ({}));',
    '        count[0] = needed[0];',
    '        if (RmGetList(h[0], needed, count, buf, reasons) === 0) {',
    '          for (let i = 0; i < count[0]; i++) {',
    '            const pid = Number(buf[i].Process.dwProcessId);',
    '            if (pid > 0 && !out[pid]) out[pid] = item.uin;',
    '            matched = true;',
    '          }',
    '        }',
    '      }',
    '    } finally { RmEndSession(h[0]); }',
    '    if (matched) break;',
    '  }',
    '}',
    'process.stdout.write(JSON.stringify(out));',
  ].join('\n')
  const res = spawnSync(node.binary, ['-e', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
    env: {
      ...process.env,
      AB_KOFFI: koffiPath,
      AB_ITEMS: JSON.stringify(candidates),
    },
  })
  if (res.status !== 0 || !res.stdout) return null
  try {
    const parsed = JSON.parse(res.stdout) as Record<string, string>
    const map = new Map<number, string>()
    for (const [pidStr, uin] of Object.entries(parsed)) {
      const pid = Number(pidStr)
      if (Number.isFinite(pid) && pid > 0 && /^\d{5,13}$/.test(String(uin))) {
        map.set(pid, String(uin))
      }
    }
    return map
  } catch {
    return null
  }
}

export function detectLoggedInQqUinsByPid(
  pids: number[],
  runtimeDir?: string,
  forceRefresh = false,
): Map<number, string> {
  const now = Date.now()
  if (!forceRefresh && pidUinCache && now - pidUinCache.at < 2500) {
    return pidUinCache.map
  }
  const result = new Map<number, string>()
  try {
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || ''
      const partDir = appData ? join(appData, 'QQ', 'Partitions') : ''
      if (partDir && existsSync(partDir)) {
        const candidates: Array<{ uin: string; files: string[] }> = []
        for (const entry of readdirSync(partDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const match = /^qqnt_(\d{5,13})$/.exec(entry.name)
          if (!match) continue
          const dir = join(partDir, entry.name)
          const files = [
            join(dir, 'Local Storage', 'leveldb', 'LOCK'),
            join(dir, 'Session Storage', 'LOCK'),
            join(dir, 'IndexedDB', 'app_._0.indexeddb.leveldb', 'LOCK'),
          ].filter((file) => existsSync(file))
          if (files.length) candidates.push({ uin: match[1], files })
        }
        if (candidates.length) {
          const probed = runtimeDir ? probeWindowsQqUinsByKoffi(runtimeDir, candidates) : null
          if (probed) {
            for (const [pid, uin] of probed) result.set(pid, uin)
          }
        }
      }
    } else if (process.platform === 'linux') {
      for (const pid of pids) {
        if (!Number.isFinite(pid) || pid <= 0) continue
        const fdDir = `/proc/${pid}/fd`
        if (!existsSync(fdDir)) continue
        try {
          for (const fd of readdirSync(fdDir)) {
            try {
              const target = readlinkSync(join(fdDir, fd))
              const match = /Partitions\/qqnt_(\d{5,13})\//.exec(target)
              if (match) {
                result.set(pid, match[1])
                break
              }
            } catch {}
          }
        } catch {}
      }
    }
  } catch {}
  pidUinCache = { at: now, map: result }
  return result
}

try {
  dns.setDefaultResultOrder('ipv4first')
} catch {}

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

function readMeta(baseDir?: string): DaemonMeta {
  const file = notRainMeowMetaPath(baseDir)
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as DaemonMeta
  } catch {
    return {}
  }
}

function writeMeta(patch: DaemonMeta, baseDir?: string) {
  const root = notRainMeowRootDir(baseDir)
  mkdirSync(root, { recursive: true })
  const merged = { ...readMeta(baseDir), ...patch }
  writeFileSync(notRainMeowMetaPath(baseDir), JSON.stringify(merged, null, 2), 'utf8')
}

function resolveSystemNode(): { binary: string; version: string } {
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

export function checkNotRainMeowEnv(opts?: {
  baseDir?: string
  platform?: string
  arch?: string
  nodeVersion?: string
}): NotRainMeowEnvReport {
  const platform = opts?.platform ?? process.platform
  const arch = opts?.arch ?? process.arch
  const node = opts?.nodeVersion
    ? { binary: 'node', version: opts.nodeVersion }
    : resolveSystemNode()
  const runtimeDir = notRainMeowRuntimeDir(opts?.baseDir)
  const installed = isNotRainMeowInstalled(opts?.baseDir)
  const running = Boolean(daemonSingleton && !daemonSingleton.exited && !daemonSingleton.stopping)
  const nodeOk = compareSemver(node.version, NOTRAINMEOW_MIN_NODE) >= 0
  const platformOk =
    (platform === 'win32' || platform === 'linux') && (arch === 'x64' || arch === 'arm64')
  const checks: NotRainMeowEnvCheck[] = [
    {
      id: 'node',
      label: `Node.js >= ${NOTRAINMEOW_MIN_NODE}`,
      ok: nodeOk,
      detail: nodeOk
        ? `当前 v${node.version}，满足要求`
        : `当前 v${node.version}，请升级到 Node.js ${NOTRAINMEOW_MIN_NODE} 或更高版本`,
      fatal: true,
    },
    {
      id: 'platform',
      label: '系统与架构支持',
      ok: platformOk,
      detail: platformOk
        ? `${platform}/${arch} 支持内置 OneBot 协议端`
        : `${platform}/${arch} 暂不支持内置 OneBot 协议端，请改用外置 OneBot V11`,
      fatal: true,
    },
    {
      id: 'runtime',
      label: '内置协议端运行组件',
      ok: installed,
      detail: installed ? '已下载至数据目录' : '首次使用自动接入时将自动下载最新运行包',
      fatal: false,
    },
  ]
  const fatal = checks.find((item) => !item.ok && item.fatal)
  return {
    ok: !fatal,
    installed,
    running,
    platform,
    arch,
    nodeVersion: node.version,
    runtimeDir,
    checks,
    message: fatal
      ? fatal.detail
      : running
        ? '内置协议端服务运行中'
        : installed
          ? '内置协议端组件已就绪'
          : '等待初始化内置协议端',
  }
}

export function selectNotRainMeowRelease(releases: unknown): NotRainMeowRelease | null {
  if (!Array.isArray(releases)) return null
  for (const item of releases) {
    if (!item || typeof item !== 'object') continue
    const rel = item as {
      draft?: boolean
      tag_name?: string
      name?: string
      assets?: Array<{
        name?: string
        browser_download_url?: string
        size?: number
      }>
    }
    if (rel.draft) continue
    const assets = Array.isArray(rel.assets) ? rel.assets : []
    const lite =
      assets.find(
        (asset) =>
          typeof asset.name === 'string' &&
          /^NotRainMeow-.*-lite\.zip$/i.test(asset.name) &&
          typeof asset.browser_download_url === 'string' &&
          asset.browser_download_url,
      ) ||
      assets.find(
        (asset) =>
          typeof asset.name === 'string' &&
          /\.zip$/i.test(asset.name) &&
          typeof asset.browser_download_url === 'string' &&
          asset.browser_download_url,
      )
    if (lite && lite.browser_download_url && lite.name) {
      return {
        tag: String(rel.tag_name || rel.name || 'latest'),
        name: String(rel.name || rel.tag_name || lite.name),
        assetName: lite.name,
        downloadUrl: lite.browser_download_url,
        size: Number(lite.size) || 0,
      }
    }
  }
  return null
}

function apifoxEndpoint(): string {
  return (
    GITHUB_MIRRORS.find((item) => item.id === 'apifox')?.base ||
    'https://web-proxy.apifox.cn/api/v1/request'
  )
}

/**
 * 一个 NotRainMeow 地址的全部来源，按先后排：原地址、换到其他发布站的同一路径、
 * 用户自定义的镜像。
 */
export function notRainMeowSourceUrls(url: string, mirrors?: GithubMirrorOptions): string[] {
  const out = [url]
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return out
  }
  if (NOTRAINMEOW_HOSTS.includes(parsed.origin)) {
    for (const host of NOTRAINMEOW_HOSTS) {
      if (host !== parsed.origin) out.push(host + parsed.pathname + parsed.search)
    }
  }
  for (const mirror of customMirrorsFor(mirrors, 'notrainmeow')) {
    const address = customMirrorAddress(mirror, parsed)
    if (address && !out.includes(address)) out.push(address)
  }
  return out
}

export async function fetchWithApifoxFallback<T>(
  url: string | string[],
  accept: (response: Response, viaApifox: boolean) => Promise<T>,
  opts?: {
    mirrors?: GithubMirrorOptions
    signal?: AbortSignal
    fetcher?: typeof fetch
    timeoutMs?: number
    retries?: number
    staggerMs?: number
  },
): Promise<T> {
  const fetcher = opts?.fetcher ?? fetch
  const urls = (Array.isArray(url) ? url : [url]).filter(Boolean)
  if (!urls.length) throw new Error('没有可用的下载地址')
  const selected = proxyOptions(opts?.mirrors)
  const useApifox = selected.proxyEnabled && selected.proxies.includes('apifox')
  const timeoutMs = opts?.timeoutMs ?? 20000
  const staggerMs = opts?.staggerMs ?? SOURCE_STAGGER_MS
  const maxAttempts = Math.max(1, (opts?.retries ?? 1) + 1)
  opts?.signal?.throwIfAborted()

  type Candidate = { address: string; init: RequestInit; viaApifox: boolean }
  const direct = (address: string): Candidate => ({
    address,
    init: { method: 'GET', headers: { accept: '*/*' } },
    viaApifox: false,
  })
  // 主地址（和 Apifox）立刻开始；其余来源错开启动，前面全部失败时立刻补上。
  const immediate: Candidate[] = []
  if (useApifox) {
    immediate.push({
      address: apifoxEndpoint(),
      init: {
        method: 'POST',
        headers: {
          'api-u': urls[0],
          'api-o0': 'method=GET',
          'content-type': 'application/json',
        },
        body: '{}',
      },
      viaApifox: true,
    })
  }
  immediate.push(direct(urls[0]))
  const delayed = urls.slice(1).map(direct)

  const runOnce = () =>
    new Promise<T>((resolve, reject) => {
      const stops: AbortController[] = []
      const timers: ReturnType<typeof setTimeout>[] = []
      const errors: unknown[] = []
      let started = 0
      let failed = 0
      let next = 0
      let done = false
      const finish = (winner?: AbortController) => {
        done = true
        for (const timer of timers) clearTimeout(timer)
        for (const stop of stops) if (stop !== winner) stop.abort()
      }
      const run = async ({ address, init, viaApifox }: Candidate, stop: AbortController) => {
        const signals: AbortSignal[] = [stop.signal]
        if (opts?.signal) signals.push(opts.signal)
        if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
        const signal = AbortSignal.any(signals)
        const response = await fetcher(address, { ...init, signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        if (viaApifox) {
          const apiErr = response.headers.get('api-e')
          if (apiErr) throw new Error(`代理请求上游失败：${apiErr}`)
          const apiStatus = Number(response.headers.get('api-s') || 0)
          if (apiStatus >= 400) throw new Error(`上游返回 HTTP ${apiStatus}`)
        }
        const result = await accept(response, viaApifox)
        signal.throwIfAborted()
        return result
      }
      const start = (candidate: Candidate) => {
        const stop = new AbortController()
        stops.push(stop)
        started++
        run(candidate, stop).then(
          (result) => {
            if (done) return
            finish(stop)
            resolve(result)
          },
          (error) => {
            stop.abort()
            if (done) return
            errors.push(error)
            failed++
            if (failed < started) return
            if (next < delayed.length && !opts?.signal?.aborted) return startNext()
            finish()
            reject(errors[0])
          },
        )
      }
      const startNext = () => {
        if (!done && next < delayed.length) start(delayed[next++])
      }
      for (const candidate of immediate) start(candidate)
      delayed.forEach((_, i) => timers.push(setTimeout(startNext, (i + 1) * staggerMs)))
    })

  let lastError: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    opts?.signal?.throwIfAborted()
    try {
      return await runOnce()
    } catch (error) {
      opts?.signal?.throwIfAborted()
      lastError = error
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 600))
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || '网络请求失败'))
}

export async function downloadNotRainMeowZip(
  url: string,
  expectedTotal: number,
  opts?: {
    mirrors?: GithubMirrorOptions
    signal?: AbortSignal
    fetcher?: typeof fetch
    timeoutMs?: number
    directHeadstartMs?: number
    stallCheckMs?: number
    minBytesPerSec?: number
    onProgress?: (downloadedBytes: number, totalBytes: number) => void
  },
): Promise<Buffer> {
  const fetcher = opts?.fetcher ?? fetch
  const selected = proxyOptions(opts?.mirrors)
  const useApifox = selected.proxyEnabled && selected.proxies.includes('apifox')
  const timeoutMs = opts?.timeoutMs ?? 180000
  const headstartMs = opts?.directHeadstartMs ?? DIRECT_HEADSTART_MS
  const stallCheckMs = opts?.stallCheckMs ?? DIRECT_STALL_CHECK_MS
  const minBytesPerSec = opts?.minBytesPerSec ?? DIRECT_MIN_BYTES_PER_SEC
  opts?.signal?.throwIfAborted()

  let maxDownloaded = 0
  let reportedTotal = expectedTotal > 0 ? expectedTotal : 0
  const reportProgress = (downloaded: number, total: number) => {
    if (total > reportedTotal) reportedTotal = total
    if (downloaded > maxDownloaded) maxDownloaded = downloaded
    opts?.onProgress?.(maxDownloaded, reportedTotal)
  }

  const runCandidate = async (
    address: string,
    init: RequestInit,
    viaApifox: boolean,
    stop: AbortController,
    onChunk?: (downloaded: number) => void,
  ): Promise<Buffer> => {
    const signals: AbortSignal[] = [stop.signal]
    if (opts?.signal) signals.push(opts.signal)
    if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
    const signal = AbortSignal.any(signals)
    try {
      const response = await fetcher(address, { ...init, signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      if (viaApifox) {
        const apiErr = response.headers.get('api-e')
        if (apiErr) throw new Error(`代理请求上游失败：${apiErr}`)
        const apiStatus = Number(response.headers.get('api-s') || 0)
        if (apiStatus >= 400) throw new Error(`上游返回 HTTP ${apiStatus}`)
      }
      const headerLen = Number(response.headers.get('content-length') || 0)
      const total = expectedTotal || headerLen
      const limit = Math.min(expectedTotal || MAX_ZIP_BYTES, MAX_ZIP_BYTES)
      if (headerLen > MAX_ZIP_BYTES || total > MAX_ZIP_BYTES) throw new Error('协议端压缩包过大')
      if (!response.body) throw new Error('协议端下载返回了空响应')
      const reader = response.body.getReader()
      const chunks: Buffer[] = []
      let downloaded = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        signal.throwIfAborted()
        const piece = Buffer.from(value)
        if (chunks.length === 0 && piece.length >= 4 && piece.readUInt32LE(0) !== 0x04034b50) {
          throw new Error('返回的不是有效的 zip 文件')
        }
        chunks.push(piece)
        downloaded += piece.length
        if (downloaded > limit) throw new Error('下载大小超过压缩包预期')
        onChunk?.(downloaded)
        reportProgress(downloaded, total)
      }
      if (expectedTotal && downloaded !== expectedTotal) throw new Error('下载的压缩包不完整')
      const combined = Buffer.concat(chunks)
      if (combined.length < 22 || combined.readUInt32LE(0) !== 0x04034b50) {
        throw new Error('下载的压缩包不完整')
      }
      return combined
    } catch (error) {
      stop.abort()
      throw error
    }
  }

  const [primary, ...alternates] = notRainMeowSourceUrls(url, opts?.mirrors)
  const directStop = new AbortController()
  let directBytes = 0
  const direct = runCandidate(
    primary,
    { method: 'GET', headers: { accept: '*/*' } },
    false,
    directStop,
    (bytes) => {
      directBytes = bytes
    },
  )
  if (!useApifox && !alternates.length) return direct

  const proxyStop = new AbortController()
  let startProxy!: () => void
  const fallback = new Promise<void>((resolve) => {
    startProxy = resolve
  })
  const headstart = setTimeout(() => {
    if (!directBytes) startProxy()
  }, headstartMs)
  let sampleBytes = 0
  let sampleTime = performance.now()
  let sampling: ReturnType<typeof setTimeout>
  const checkSpeed = () => {
    const now = performance.now()
    const rate = ((directBytes - sampleBytes) * 1000) / Math.max(1, now - sampleTime)
    if (rate < minBytesPerSec) return startProxy()
    sampleBytes = directBytes
    sampleTime = now
    sampling = setTimeout(checkSpeed, stallCheckMs)
  }
  sampling = setTimeout(checkSpeed, stallCheckMs)
  direct.catch(startProxy)
  // 直连没动静或太慢时，其他发布站、自定义镜像和 Apifox 一起并行下载，谁先下完用谁。
  const backups: Array<{ address: string; init: RequestInit; viaApifox: boolean }> =
    alternates.map((address) => ({
      address,
      init: { method: 'GET', headers: { accept: '*/*' } },
      viaApifox: false,
    }))
  if (useApifox) {
    backups.push({
      address: apifoxEndpoint(),
      init: {
        method: 'POST',
        headers: { 'api-u': primary, 'api-o0': 'method=GET', 'content-type': 'application/json' },
        body: '{}',
      },
      viaApifox: true,
    })
  }
  const backupStops = backups.map(() => new AbortController())
  const proxies = backups.map((backup, i) =>
    fallback.then(() => {
      clearTimeout(sampling)
      proxyStop.signal.throwIfAborted()
      opts?.signal?.throwIfAborted()
      return runCandidate(backup.address, backup.init, backup.viaApifox, backupStops[i])
    }),
  )
  try {
    return await Promise.any([direct, ...proxies])
  } catch (error) {
    opts?.signal?.throwIfAborted()
    throw error instanceof AggregateError ? error.errors[0] : error
  } finally {
    clearTimeout(headstart)
    clearTimeout(sampling)
    directStop.abort()
    proxyStop.abort()
    for (const stop of backupStops) stop.abort()
    startProxy()
  }
}

export async function resolveLatestNotRainMeowRelease(opts?: {
  mirrors?: GithubMirrorOptions
  signal?: AbortSignal
  fetcher?: typeof fetch
  apiUrl?: string
}): Promise<NotRainMeowRelease> {
  const apiUrl = opts?.apiUrl || NOTRAINMEOW_RELEASES_API
  const release = await fetchWithApifoxFallback(
    notRainMeowSourceUrls(apiUrl, opts?.mirrors),
    async (response) => {
      const text = await response.text()
      if (!text.trim()) throw new Error('版本接口返回空响应')
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error('版本接口返回的数据格式无效')
      }
      const picked = selectNotRainMeowRelease(data)
      if (!picked) throw new Error('未在 Release 中找到内置协议端压缩包')
      return picked
    },
    { ...opts, timeoutMs: 15000, retries: 2 },
  )
  return release
}

function normalizeZipEntryName(rawName: string): string {
  return rawName
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
}

function isSafeZipPath(entryName: string): boolean {
  if (!entryName || entryName.includes('\0') || /^[a-zA-Z]:/.test(entryName)) return false
  const parts = entryName.split('/').filter(Boolean)
  if (!parts.length) return false
  return parts.every(
    (seg) =>
      seg !== '.' &&
      seg !== '..' &&
      !/[:<>"|?*\u0000-\u001f]/.test(seg) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(seg),
  )
}

export function extractNotRainMeowZip(buf: Buffer, targetDir: string): number {
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('下载的文件不是有效的 zip 压缩包')
  const count = buf.readUInt16LE(end + 10)
  let pointer = buf.readUInt32LE(end + 16)
  const rawEntries: Array<{ name: string; data: Buffer }> = []
  let totalBytes = 0
  for (let i = 0; i < count; i++) {
    if (pointer + 46 > buf.length || buf.readUInt32LE(pointer) !== 0x02014b50) {
      throw new Error('zip 中央目录损坏')
    }
    const flags = buf.readUInt16LE(pointer + 8)
    const method = buf.readUInt16LE(pointer + 10)
    const crc = buf.readUInt32LE(pointer + 16)
    const packed = buf.readUInt32LE(pointer + 20)
    const size = buf.readUInt32LE(pointer + 24)
    const nameLen = buf.readUInt16LE(pointer + 28)
    const extraLen = buf.readUInt16LE(pointer + 30)
    const commentLen = buf.readUInt16LE(pointer + 32)
    const localOffset = buf.readUInt32LE(pointer + 42)
    const rawName = buf.toString('utf8', pointer + 46, pointer + 46 + nameLen)
    pointer += 46 + nameLen + extraLen + commentLen
    if (flags & 1) throw new Error('zip 不能加密')
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue
    const name = normalizeZipEntryName(rawName)
    if (!isSafeZipPath(name)) throw new Error(`zip 包含不安全路径：${rawName}`)
    if (method !== 0 && method !== 8) throw new Error(`zip 使用了不支持的压缩方式：${name}`)
    totalBytes += size
    if (totalBytes > MAX_ZIP_BYTES) throw new Error('解压体积超出安全上限')
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('zip 本地文件头损坏')
    }
    const start =
      localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
    const compressed = buf.subarray(start, start + packed)
    const data =
      method === 8
        ? inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_BYTES })
        : Buffer.from(compressed)
    if (data.length !== size || crc32(data) !== crc) throw new Error(`zip 校验失败：${name}`)
    rawEntries.push({ name, data })
  }
  if (!rawEntries.length) throw new Error('zip 压缩包为空')

  const firstSegments = new Set(rawEntries.map((entry) => entry.name.split('/')[0]))
  const stripRoot =
    firstSegments.size === 1 &&
    rawEntries.every((entry) => entry.name.includes('/')) &&
    !rawEntries.some((entry) => entry.name === 'index.mjs')

  mkdirSync(targetDir, { recursive: true })
  for (const entry of rawEntries) {
    const rel = stripRoot ? entry.name.split('/').slice(1).join('/') : entry.name
    if (!rel) continue
    const outPath = join(targetDir, rel)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, entry.data)
  }
  return rawEntries.length
}

export function cleanupNotRainMeowStaging(baseDir?: string) {
  const root = notRainMeowRootDir(baseDir)
  if (!existsSync(root)) return
  try {
    for (const name of readdirSync(root)) {
      if (name.startsWith('.staging-') || name.endsWith('.tmp')) {
        rmSync(join(root, name), { recursive: true, force: true })
      }
    }
  } catch {}
}

export async function downloadAndInstallNotRainMeow(opts?: {
  baseDir?: string
  mirrors?: GithubMirrorOptions
  signal?: AbortSignal
  fetcher?: typeof fetch
  apiUrl?: string
  onProgress?: (info: {
    phase: 'downloading' | 'extracting'
    stage: string
    progress: number
    downloadedBytes: number
    totalBytes: number
    version?: string
  }) => void
}): Promise<{ release: NotRainMeowRelease; runtimeDir: string }> {
  const root = notRainMeowRootDir(opts?.baseDir)
  const runtimeDir = notRainMeowRuntimeDir(opts?.baseDir)
  mkdirSync(root, { recursive: true })
  const stagingDir = join(root, '.staging-' + randomUUID().slice(0, 8))
  mkdirSync(stagingDir, { recursive: true })

  try {
    opts?.onProgress?.({
      phase: 'downloading',
      stage: '正在获取内置协议端最新版本信息…',
      progress: 5,
      downloadedBytes: 0,
      totalBytes: 0,
    })
    const release = await resolveLatestNotRainMeowRelease({
      mirrors: opts?.mirrors,
      signal: opts?.signal,
      fetcher: opts?.fetcher,
      apiUrl: opts?.apiUrl,
    })
    opts?.signal?.throwIfAborted()

    opts?.onProgress?.({
      phase: 'downloading',
      stage: `正在下载内置协议端 ${release.tag}…`,
      progress: 10,
      downloadedBytes: 0,
      totalBytes: release.size,
      version: release.tag,
    })

    let maxProgress = 10
    let maxBytes = 0
    const zipBuffer = await downloadNotRainMeowZip(release.downloadUrl, release.size, {
      mirrors: opts?.mirrors,
      signal: opts?.signal,
      fetcher: opts?.fetcher,
      timeoutMs: 180000,
      onProgress: (downloaded, total) => {
        const effectiveTotal = total > 0 ? total : release.size
        if (downloaded > maxBytes) maxBytes = downloaded
        const ratio = effectiveTotal > 0 ? Math.min(1, maxBytes / effectiveTotal) : 0.4
        const nextProgress = Math.max(maxProgress, Math.round(10 + ratio * 65))
        maxProgress = nextProgress
        opts?.onProgress?.({
          phase: 'downloading',
          stage: `正在下载内置协议端 ${release.tag}…`,
          progress: nextProgress,
          downloadedBytes: maxBytes,
          totalBytes: effectiveTotal,
          version: release.tag,
        })
      },
    })

    opts?.signal?.throwIfAborted()
    opts?.onProgress?.({
      phase: 'extracting',
      stage: '正在解压并部署内置协议端运行环境…',
      progress: 80,
      downloadedBytes: zipBuffer.length,
      totalBytes: zipBuffer.length,
      version: release.tag,
    })

    const extractDir = join(stagingDir, 'extracted')
    extractNotRainMeowZip(zipBuffer, extractDir)
    if (!existsSync(join(extractDir, 'index.mjs'))) {
      throw new Error('压缩包中缺少 index.mjs 入口文件')
    }
    opts?.signal?.throwIfAborted()

    const preservedConfigDir = join(stagingDir, 'preserved-config')
    if (existsSync(join(runtimeDir, 'config'))) {
      renameSync(join(runtimeDir, 'config'), preservedConfigDir)
    }
    rmSync(runtimeDir, { recursive: true, force: true })
    renameSync(extractDir, runtimeDir)
    if (existsSync(preservedConfigDir)) {
      rmSync(join(runtimeDir, 'config'), { recursive: true, force: true })
      renameSync(preservedConfigDir, join(runtimeDir, 'config'))
    }
    ensureNotRainMeowWebuiTokenBootstrap(runtimeDir)

    writeMeta(
      {
        tag: release.tag,
        assetName: release.assetName,
        installedAt: Date.now(),
      },
      opts?.baseDir,
    )

    opts?.onProgress?.({
      phase: 'extracting',
      stage: '内置协议端部署完成',
      progress: 92,
      downloadedBytes: zipBuffer.length,
      totalBytes: zipBuffer.length,
      version: release.tag,
    })
    return { release, runtimeDir }
  } finally {
    rmSync(stagingDir, { recursive: true, force: true })
  }
}

export function findFreeLocalPort(preferred?: number): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const tryPort = (port: number) => {
      const server = net.createServer()
      server.unref()
      server.once('error', () => {
        if (port !== 0) tryPort(0)
        else rejectPort(new Error('无法分配本地空闲端口'))
      })
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address()
        const bound = typeof addr === 'object' && addr ? addr.port : 0
        server.close(() => {
          if (bound > 0) resolvePort(bound)
          else rejectPort(new Error('无法分配本地空闲端口'))
        })
      })
    }
    tryPort(preferred && preferred > 0 && preferred < 65536 ? preferred : 0)
  })
}

function killDaemonOnly(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (child.connected) {
      child.send('shutdown')
      child.disconnect()
    }
  } catch {}
  try {
    child.stdin?.end()
  } catch {}
  try {
    child.kill('SIGTERM')
  } catch {}
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 3000,
      })
    } catch {}
  } else {
    setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill('SIGKILL')
      } catch {}
    }, 1500).unref()
  }
}

function installExitHooks() {
  if (exitHooksInstalled) return
  exitHooksInstalled = true
  const onExit = () => {
    stopNotRainMeowDaemon()
  }
  process.once('exit', onExit)
  process.once('SIGINT', onExit)
  process.once('SIGTERM', onExit)
  if (process.platform === 'win32') process.once('SIGBREAK', onExit)
}

export function stopNotRainMeowDaemon() {
  if (pendingStopTimer) {
    clearTimeout(pendingStopTimer)
    pendingStopTimer = null
  }
  const active = daemonSingleton
  daemonSingleton = null
  daemonStartPromise = null
  if (!active) return
  active.stopping = true
  killDaemonOnly(active.child)
}

export async function resetNotRainMeowWebuiToken(opts?: {
  baseDir?: string
  log?: NotRainMeowLogger
}): Promise<{ url: string; token: string }> {
  const runtimeDir = notRainMeowRuntimeDir(opts?.baseDir)
  const webuiJson = join(runtimeDir, 'config', 'webui.json')
  if (existsSync(webuiJson)) {
    try {
      rmSync(webuiJson, { force: true })
    } catch {}
  }
  if (daemonSingleton && !daemonSingleton.exited && !daemonSingleton.stopping) {
    try {
      const token = await loginDaemon(daemonSingleton.url)
      daemonSingleton.token = token
      return {
        url: notRainMeowWebuiLink(daemonSingleton.url, token),
        token,
      }
    } catch {
      stopNotRainMeowDaemon()
    }
  }
  const daemon = await ensureNotRainMeowDaemon({
    baseDir: opts?.baseDir,
    log: opts?.log,
  })
  return {
    url: notRainMeowWebuiLink(daemon.url, daemon.token),
    token: daemon.token,
  }
}

async function loginDaemon(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${url}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: NOTRAINMEOW_DEV_PASSWORD }),
    signal,
  })
  if (!response.ok) {
    throw new Error(`内置协议端登录失败（HTTP ${response.status}）`)
  }
  const data = (await response.json()) as {
    success?: boolean
    token?: string
    message?: string
  }
  if (!data?.success || !data.token) {
    throw new Error(data?.message || '内置协议端未返回登录凭证')
  }
  return data.token
}

async function waitDaemonReady(
  daemon: ActiveDaemon,
  timeoutMs = 30000,
  signal?: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    if (daemon.exited) {
      const tail = daemon.logs.slice(-6).join(' | ')
      throw new Error(
        `内置协议端进程提前退出（退出码 ${daemon.exitCode ?? 'unknown'}）${tail ? '：' + tail : ''}`,
      )
    }
    try {
      const token = await loginDaemon(daemon.url, signal)
      daemon.token = token
      return token
    } catch {
      await new Promise((res) => setTimeout(res, 400))
    }
  }
  throw new Error('等待内置协议端 WebUI 启动超时')
}

export async function ensureNotRainMeowDaemon(opts?: {
  baseDir?: string
  signal?: AbortSignal
  log?: NotRainMeowLogger
}): Promise<ActiveDaemon> {
  if (daemonSingleton && !daemonSingleton.exited && !daemonSingleton.stopping) {
    return daemonSingleton
  }
  if (daemonStartPromise) return daemonStartPromise

  daemonStartPromise = (async () => {
    const runtimeDir = notRainMeowRuntimeDir(opts?.baseDir)
    if (!existsSync(join(runtimeDir, 'index.mjs'))) {
      throw new Error('内置协议端尚未安装，请先初始化运行环境')
    }
    ensureNotRainMeowWebuiTokenBootstrap(runtimeDir)
    const meta = readMeta(opts?.baseDir)
    const port = await findFreeLocalPort(meta.webuiPort)
    const configDir = join(runtimeDir, 'config')
    mkdirSync(configDir, { recursive: true })
    const runtimeConfigPath = join(configDir, 'runtime.json')
    let existingRuntime: Record<string, unknown> = {}
    if (existsSync(runtimeConfigPath)) {
      try {
        existingRuntime = JSON.parse(readFileSync(runtimeConfigPath, 'utf8')) as Record<
          string,
          unknown
        >
      } catch {}
    }
    writeFileSync(
      runtimeConfigPath,
      JSON.stringify(
        {
          ...existingRuntime,
          webuiPort: port,
          webuiHost: '127.0.0.1',
          hookAutoLoad: false,
        },
        null,
        2,
      ),
      'utf8',
    )
    writeMeta({ webuiPort: port }, opts?.baseDir)

    const node = resolveSystemNode()
    if (compareSemver(node.version, NOTRAINMEOW_MIN_NODE) < 0) {
      throw new Error(`需要 Node.js >= ${NOTRAINMEOW_MIN_NODE}，当前 v${node.version}`)
    }
    installExitHooks()

    const child = spawn(node.binary, ['index.mjs'], {
      cwd: runtimeDir,
      env: {
        ...process.env,
        NOTRAINMEOW_WEBUI_PORT: String(port),
        NOTRAINMEOW_WEBUI_HOST: '127.0.0.1',
        NOTRAINMEOW_DEV_MODE: '1',
        NOTRAINMEOW_HOOK_AUTOLOAD: '0',
      },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    })

    const active: ActiveDaemon = {
      child,
      port,
      url: `http://127.0.0.1:${port}`,
      token: '',
      runtimeDir,
      stopping: false,
      exited: false,
      exitCode: null,
      logs: [],
    }
    const pushLog = (chunk: Buffer) => {
      for (const raw of chunk.toString('utf8').split(/\r?\n/)) {
        const line = raw.trim()
        if (!line) continue
        active.logs.push(line)
        if (active.logs.length > 60) active.logs.shift()
        opts?.log?.debug?.(`[notrainmeow] ${line}`)
      }
    }
    child.stdout?.on('data', pushLog)
    child.stderr?.on('data', pushLog)
    child.once('exit', (code) => {
      active.exited = true
      active.exitCode = code
      if (daemonSingleton === active) daemonSingleton = null
    })
    child.once('error', (error) => {
      active.exited = true
      active.logs.push(error.message)
      if (daemonSingleton === active) daemonSingleton = null
    })

    daemonSingleton = active
    try {
      await waitDaemonReady(active, 30000, opts?.signal)
      opts?.log?.info?.(`[notrainmeow] 服务已就绪：${active.url}`)
      return active
    } catch (error) {
      if (daemonSingleton === active) daemonSingleton = null
      active.stopping = true
      killDaemonOnly(child)
      throw error
    }
  })().finally(() => {
    daemonStartPromise = null
  })

  return daemonStartPromise
}

async function daemonApi<T>(daemon: ActiveDaemon, path: string, init?: RequestInit): Promise<T> {
  const send = async () =>
    fetch(`${daemon.url}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-notrainmeow-token': daemon.token,
        ...(init?.headers || {}),
      },
    })
  let response = await send()
  if (response.status === 401) {
    daemon.token = await loginDaemon(daemon.url)
    response = await send()
  }
  const text = await response.text()
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : {}
  } catch {
    parsed = { message: text }
  }
  if (!response.ok) {
    throw new Error(String(parsed?.message || `内置协议端 API 错误（HTTP ${response.status}）`))
  }
  return parsed as T
}

export function normalizeProcessInfo(raw: unknown): NotRainMeowProcessInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, any>
  const pid = Number(item.pid)
  if (!Number.isFinite(pid) || pid <= 0) return null
  const account = item.account && typeof item.account === 'object' ? item.account : null
  const rawUin = String(item.uin || account?.uin || '').trim()
  const uin = rawUin && rawUin !== '0' && /^\d+$/.test(rawUin) ? rawUin : ''
  const nickname = String(account?.nickname || item.nickname || '').trim()
  return {
    pid,
    name: String(item.name || 'QQ'),
    path: String(item.path || ''),
    injected: Boolean(item.injected || item.connected || item.status === 'connected'),
    connected: Boolean(item.connected || item.status === 'connected'),
    loggedIn: Boolean(item.loggedIn || uin),
    uin,
    nickname,
    avatarUrl: qqAvatarUrl(uin),
    status: String(item.status || (item.injected ? 'injected' : 'idle')),
    error: String(item.error || ''),
    qrPicture: String(item.qrPicture || ''),
  }
}

export async function listNotRainMeowProcesses(opts?: {
  baseDir?: string
  signal?: AbortSignal
  log?: NotRainMeowLogger
  lookupNickname?: (uin: string) => string | undefined
  forceRefreshUin?: boolean
}): Promise<NotRainMeowProcessInfo[]> {
  const daemon = await ensureNotRainMeowDaemon(opts)
  const data = await daemonApi<{ list?: unknown[] }>(daemon, '/api/processes', {
    method: 'GET',
    signal: opts?.signal,
  })
  const rows = (Array.isArray(data.list) ? data.list : [])
    .map(normalizeProcessInfo)
    .filter((item): item is NotRainMeowProcessInfo => Boolean(item))
  if (rows.some((item) => !item.uin)) {
    const detected = detectLoggedInQqUinsByPid(
      rows.map((item) => item.pid),
      daemon.runtimeDir,
      Boolean(opts?.forceRefreshUin),
    )
    for (const row of rows) {
      if (!row.uin) {
        const detectedUin = detected.get(row.pid) || ''
        if (detectedUin) {
          row.uin = detectedUin
          row.loggedIn = true
          row.avatarUrl = qqAvatarUrl(detectedUin)
        }
      }
    }
  }
  if (opts?.lookupNickname) {
    for (const row of rows) {
      if (!row.nickname && row.uin) {
        const found = opts.lookupNickname(row.uin)
        if (found) row.nickname = found
      }
    }
  }
  return rows
}

export async function launchNotRainMeowQq(opts?: {
  baseDir?: string
  signal?: AbortSignal
  log?: NotRainMeowLogger
}): Promise<{ ok: boolean; pid?: number; path?: string; message?: string }> {
  const daemon = await ensureNotRainMeowDaemon(opts)
  const data = await daemonApi<{
    ok?: boolean
    success?: boolean
    pid?: number
    path?: string
    message?: string
  }>(daemon, '/api/processes/launch', {
    method: 'POST',
    body: '{}',
    signal: opts?.signal,
  })
  return {
    ok: data.ok !== false && data.success !== false,
    pid: data.pid,
    path: data.path,
    message: data.message,
  }
}

export function buildOneBotWsConfig(
  existing: Record<string, any> | undefined,
  opts: {
    port: number
    accessToken: string
    name?: string
    disableDefaultEndpoints?: boolean
  },
): Record<string, any> {
  const targetName = opts.name || NOTRAINMEOW_DEFAULT_WS_NAME
  const base = existing && typeof existing === 'object' ? structuredClone(existing) : {}
  const networks = base.networks && typeof base.networks === 'object' ? base.networks : {}
  const rawHttpServers = Array.isArray(networks.httpServers) ? [...networks.httpServers] : []
  const httpServers = opts.disableDefaultEndpoints
    ? rawHttpServers.map((item: any) =>
        item && (item.name === 'http-default' || Number(item.port) === 3000)
          ? { ...item, enabled: false }
          : item,
      )
    : rawHttpServers
  const rawWsServers = Array.isArray(networks.wsServers) ? [...networks.wsServers] : []
  const wsServers = opts.disableDefaultEndpoints
    ? rawWsServers.map((item: any) =>
        item &&
        item.name !== targetName &&
        (item.name === 'ws-default' || Number(item.port) === 3001)
          ? { ...item, enabled: false }
          : item,
      )
    : rawWsServers
  const nextEntry = {
    name: targetName,
    enabled: true,
    host: '127.0.0.1',
    port: opts.port,
    path: '/',
    role: 'Universal',
    accessToken: opts.accessToken,
    messageFormat: 'array',
    reportSelfMessage: false,
  }
  const index = wsServers.findIndex((item: any) => item && item.name === targetName)
  if (index >= 0) wsServers[index] = { ...wsServers[index], ...nextEntry }
  else wsServers.push(nextEntry)
  return {
    ...base,
    networks: {
      httpServers,
      httpClients: Array.isArray(networks.httpClients) ? networks.httpClients : [],
      wsClients: Array.isArray(networks.wsClients) ? networks.wsClients : [],
      wsServers,
    },
    statusCommand: base.statusCommand || {
      enabled: true,
      swallow: false,
      cooldownSeconds: 5,
      trigger: '#nrm',
    },
  }
}

export async function provisionNotRainMeowOneBotWs(
  daemon: ActiveDaemon,
  uin: string,
  preferred?: { wsUrl?: string; wsToken?: string; baseDir?: string },
): Promise<{ wsUrl: string; wsToken: string }> {
  let existing: Record<string, any> | undefined
  try {
    const res = await daemonApi<{ config?: Record<string, any> }>(
      daemon,
      `/api/config/${encodeURIComponent(uin)}`,
      { method: 'GET' },
    )
    existing = res?.config
  } catch {}

  const meta = readMeta(preferred?.baseDir)
  const initialized = Array.isArray(meta.initializedUins) ? meta.initializedUins : []
  const isFirstInit = !initialized.includes(uin)

  const existingServer = Array.isArray(existing?.networks?.wsServers)
    ? existing.networks.wsServers.find((item: any) => item?.name === NOTRAINMEOW_DEFAULT_WS_NAME)
    : undefined

  let preferredPort = 0
  if (preferred?.wsUrl) {
    try {
      preferredPort = Number(new URL(preferred.wsUrl).port || 0)
    } catch {}
  }
  const existingPort = Number(existingServer?.port || 0)
  let port = preferredPort || existingPort || (await findFreeLocalPort())
  const accessToken =
    (preferred?.wsToken && preferred.wsToken.trim()) ||
    (typeof existingServer?.accessToken === 'string' && existingServer.accessToken.trim()) ||
    randomBytes(16).toString('hex')

  const applyConfig = async (targetPort: number) => {
    const nextConfig = buildOneBotWsConfig(existing, {
      port: targetPort,
      accessToken,
      disableDefaultEndpoints: isFirstInit,
    })
    return daemonApi<{
      applied?: boolean
      errors?: Array<{ name?: string; kind?: string; error?: string; message?: string }>
    }>(daemon, `/api/config/${encodeURIComponent(uin)}`, {
      method: 'POST',
      body: JSON.stringify(nextConfig),
    })
  }

  const firstRes = await applyConfig(port)
  const aurabotFailed =
    Array.isArray(firstRes?.errors) &&
    firstRes.errors.some(
      (item) =>
        item?.name === NOTRAINMEOW_DEFAULT_WS_NAME ||
        String(item?.error || item?.message || '').includes(`:${port}`),
    )
  if (aurabotFailed) {
    port = await findFreeLocalPort()
    await applyConfig(port)
  }

  if (isFirstInit) {
    writeMeta({ initializedUins: [...new Set([...initialized, uin])] }, preferred?.baseDir)
  }
  return {
    wsUrl: `ws://127.0.0.1:${port}`,
    wsToken: accessToken,
  }
}

export async function injectNotRainMeowProcess(
  pid: number,
  opts?: { baseDir?: string; signal?: AbortSignal; log?: NotRainMeowLogger },
): Promise<NotRainMeowInjectResult> {
  const conflicts = detectNotRainMeowConflicts({
    baseDir: opts?.baseDir,
    forceRefresh: true,
  })
  if (conflicts.length) {
    throw new Error(formatNotRainMeowConflictError(conflicts))
  }
  const daemon = await ensureNotRainMeowDaemon(opts)
  const loadRes = await daemonApi<{
    success?: boolean
    process?: unknown
    message?: string
  }>(daemon, `/api/processes/${pid}/load`, {
    method: 'POST',
    body: '{}',
    signal: opts?.signal,
  })
  let info = normalizeProcessInfo(loadRes.process)
  if (loadRes.success === false && info?.error) {
    throw new Error(`注入 QQ 进程失败：${info.error}`)
  }

  const deadline = Date.now() + 20000
  while (Date.now() < deadline && (!info || !/^\d+$/.test(info.uin))) {
    opts?.signal?.throwIfAborted()
    await new Promise((res) => setTimeout(res, 700))
    const list = await listNotRainMeowProcesses(opts)
    const found = list.find((item) => item.pid === pid)
    if (found) {
      info = found
      if (found.status === 'error' && found.error) {
        throw new Error(`注入 QQ 进程失败：${found.error}`)
      }
      if (/^\d+$/.test(found.uin)) break
    }
  }

  if (!info || !/^\d+$/.test(info.uin)) {
    throw new Error(
      '已尝试注入该 QQ 进程，但尚未检测到已登录的 QQ 号，请先在 QQ 客户端完成登录后重试',
    )
  }

  const ws = await provisionNotRainMeowOneBotWs(daemon, info.uin, { baseDir: opts?.baseDir })
  return {
    pid: info.pid,
    uin: info.uin,
    nickname: info.nickname,
    wsUrl: ws.wsUrl,
    wsToken: ws.wsToken,
    process: info,
  }
}

export async function ensureNotRainMeowAccountReady(opts: {
  selfId?: string
  wsUrl?: string
  wsToken?: string
  baseDir?: string
  signal?: AbortSignal
  log?: NotRainMeowLogger
  getGithubOptions?: () => GithubMirrorOptions | undefined
}): Promise<{ wsUrl: string; wsToken: string; daemonUrl: string }> {
  const conflicts = detectNotRainMeowConflicts({
    baseDir: opts.baseDir,
    forceRefresh: true,
  })
  if (conflicts.length) {
    const message = formatNotRainMeowConflictError(conflicts)
    opts.log?.warn?.(`[notrainmeow] ${message}`)
    throw new Error(message)
  }
  if (!isNotRainMeowInstalled(opts.baseDir)) {
    await downloadAndInstallNotRainMeow({
      baseDir: opts.baseDir,
      mirrors: opts.getGithubOptions?.(),
      signal: opts.signal,
    })
  }
  const daemon = await ensureNotRainMeowDaemon({
    baseDir: opts.baseDir,
    signal: opts.signal,
    log: opts.log,
  })
  const processes = await listNotRainMeowProcesses({
    baseDir: opts.baseDir,
    signal: opts.signal,
    log: opts.log,
    forceRefreshUin: true,
  })
  if (!processes.length) {
    throw new Error('未检测到运行中的 QQ 进程，请先启动并登录本机 QQ 客户端')
  }

  const expectedSelfId = String(opts.selfId || '').trim()
  let target = expectedSelfId
    ? processes.find((item) => item.uin === expectedSelfId) ||
      (processes.length === 1 && !processes[0].uin ? processes[0] : undefined)
    : processes.find((item) => item.injected && item.uin) ||
      (processes.length === 1 ? processes[0] : undefined)

  if (expectedSelfId && !target) {
    throw new Error(
      `未检测到已登录 QQ ${expectedSelfId} 的本机进程，请先在 QQ 客户端登录该账号后再启动适配器`,
    )
  }

  if (target && (!target.injected || !target.connected)) {
    const res = await daemonApi<{ process?: unknown }>(
      daemon,
      `/api/processes/${target.pid}/load`,
      {
        method: 'POST',
        body: '{}',
        signal: opts.signal,
      },
    )
    target = normalizeProcessInfo(res.process) || target
    const deadline = Date.now() + 15000
    while (
      Date.now() < deadline &&
      (!target.connected || !target.uin || !/^\d+$/.test(target.uin))
    ) {
      opts.signal?.throwIfAborted()
      await new Promise((r) => setTimeout(r, 600))
      const refreshed = await listNotRainMeowProcesses({
        baseDir: opts.baseDir,
        signal: opts.signal,
        log: opts.log,
        forceRefreshUin: true,
      })
      const match = refreshed.find((item) => item.pid === target?.pid)
      if (match) target = match
    }
  }

  const uin = (expectedSelfId && /^\d+$/.test(expectedSelfId) ? expectedSelfId : target?.uin) || ''
  if (!uin) {
    throw new Error('内置协议端已启动，但尚未检测到已登录的 QQ 账号，请先在 QQ 客户端登录并注入')
  }
  const ws = await provisionNotRainMeowOneBotWs(daemon, uin, {
    baseDir: opts.baseDir,
    wsUrl: opts.wsUrl,
    wsToken: opts.wsToken,
  })
  return {
    wsUrl: ws.wsUrl,
    wsToken: ws.wsToken,
    daemonUrl: notRainMeowWebuiLink(daemon.url, daemon.token),
  }
}

export function createNotRainMeowController(opts?: {
  baseDir?: string
  getGithubOptions?: () => GithubMirrorOptions | undefined
  log?: NotRainMeowLogger
  lookupNickname?: (uin: string) => string | undefined
}) {
  let abortController: AbortController | null = null
  let activeRun: Promise<void> | null = null
  let state: Omit<NotRainMeowStatusSnapshot, 'env'> = {
    phase: 'idle',
    stage: '',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    version: readMeta(opts?.baseDir).tag || '',
    error: '',
    webuiUrl: currentNotRainMeowWebui().url,
    webuiToken: currentNotRainMeowWebui().token,
    qqDetected: false,
    processes: [],
    conflicts: [],
  }

  const snapshot = (): NotRainMeowStatusSnapshot => {
    const liveWebui = currentNotRainMeowWebui()
    const conflicts = detectNotRainMeowConflicts({ baseDir: opts?.baseDir })
    const stoppedWhileReady = !liveWebui.running && state.phase === 'ready'
    return {
      ...state,
      phase: stoppedWhileReady ? 'idle' : state.phase,
      processes: stoppedWhileReady ? [] : state.processes,
      qqDetected: stoppedWhileReady ? false : state.qqDetected,
      webuiUrl: liveWebui.running ? liveWebui.url : '',
      webuiToken: liveWebui.running ? liveWebui.token : '',
      conflicts,
      env: checkNotRainMeowEnv({ baseDir: opts?.baseDir }),
    }
  }

  const refreshProcesses = async (): Promise<NotRainMeowStatusSnapshot> => {
    if (!daemonSingleton || daemonSingleton.exited) {
      state = { ...state, processes: [], qqDetected: false }
      return snapshot()
    }
    const list = await listNotRainMeowProcesses({
      baseDir: opts?.baseDir,
      log: opts?.log,
      lookupNickname: opts?.lookupNickname,
    })
    const liveWebui = currentNotRainMeowWebui()
    state = {
      ...state,
      phase: 'ready',
      stage: list.length ? `已检测到 ${list.length} 个 QQ 进程` : '未检测到 QQ 进程，请先启动 QQ',
      progress: 100,
      error: '',
      webuiUrl: liveWebui.url,
      webuiToken: liveWebui.token,
      processes: list,
      qqDetected: list.length > 0,
    }
    return snapshot()
  }

  const start = async (): Promise<NotRainMeowStatusSnapshot> => {
    if (activeRun) return snapshot()
    const env = checkNotRainMeowEnv({ baseDir: opts?.baseDir })
    if (!env.ok) {
      state = {
        ...state,
        phase: 'failed',
        error: env.message,
        stage: env.message,
      }
      return snapshot()
    }
    const controller = new AbortController()
    abortController = controller
    state = {
      ...state,
      phase: env.installed ? 'starting' : 'downloading',
      stage: env.installed ? '正在启动内置协议端服务…' : '正在准备下载内置协议端…',
      progress: env.installed ? 75 : 5,
      downloadedBytes: 0,
      totalBytes: 0,
      error: '',
    }

    activeRun = (async () => {
      try {
        if (!isNotRainMeowInstalled(opts?.baseDir)) {
          const { release } = await downloadAndInstallNotRainMeow({
            baseDir: opts?.baseDir,
            mirrors: opts?.getGithubOptions?.(),
            signal: controller.signal,
            onProgress: (info) => {
              state = {
                ...state,
                phase: info.phase,
                stage: info.stage,
                progress: info.progress,
                downloadedBytes: info.downloadedBytes,
                totalBytes: info.totalBytes,
                version: info.version || state.version,
              }
            },
          })
          state = { ...state, version: release.tag }
        }
        controller.signal.throwIfAborted()
        state = {
          ...state,
          phase: 'starting',
          stage: '正在启动内置协议端服务…',
          progress: 94,
        }
        const daemon = await ensureNotRainMeowDaemon({
          baseDir: opts?.baseDir,
          signal: controller.signal,
          log: opts?.log,
        })
        controller.signal.throwIfAborted()
        const list = await listNotRainMeowProcesses({
          baseDir: opts?.baseDir,
          signal: controller.signal,
          log: opts?.log,
          lookupNickname: opts?.lookupNickname,
        })
        const liveWebui = currentNotRainMeowWebui()
        state = {
          ...state,
          phase: 'ready',
          stage: list.length
            ? `已检测到 ${list.length} 个 QQ 进程`
            : '未检测到 QQ 进程，请先启动 QQ',
          progress: 100,
          error: '',
          webuiUrl: liveWebui.url,
          webuiToken: liveWebui.token,
          processes: list,
          qqDetected: list.length > 0,
        }
      } catch (error) {
        if (controller.signal.aborted) {
          cleanupNotRainMeowStaging(opts?.baseDir)
          state = {
            ...state,
            phase: 'cancelled',
            stage: '已取消初始化并清理临时文件',
            progress: 0,
            error: '',
          }
        } else {
          cleanupNotRainMeowStaging(opts?.baseDir)
          const msg = error instanceof Error ? error.message : String(error)
          state = {
            ...state,
            phase: 'failed',
            stage: '初始化失败',
            error: msg,
          }
        }
      } finally {
        if (abortController === controller) abortController = null
        activeRun = null
      }
    })()

    return snapshot()
  }

  const cancel = (): NotRainMeowStatusSnapshot => {
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    cleanupNotRainMeowStaging(opts?.baseDir)
    stopNotRainMeowDaemonIfIdle()
    state = {
      ...state,
      phase: 'cancelled',
      stage: '已取消初始化并清理临时文件',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      webuiUrl: '',
      webuiToken: '',
      processes: [],
      qqDetected: false,
      error: '',
    }
    return snapshot()
  }

  const launchQq = async () => {
    const result = await launchNotRainMeowQq({
      baseDir: opts?.baseDir,
      log: opts?.log,
    })
    await new Promise((r) => setTimeout(r, 1200))
    const next = await refreshProcesses().catch(() => snapshot())
    return { result, status: next }
  }

  const inject = async (pid: number) => {
    const result = await injectNotRainMeowProcess(pid, {
      baseDir: opts?.baseDir,
      log: opts?.log,
    })
    await refreshProcesses().catch(() => {})
    return result
  }

  const resetWebuiToken = async () => {
    const res = await resetNotRainMeowWebuiToken({
      baseDir: opts?.baseDir,
      log: opts?.log,
    })
    state = {
      ...state,
      webuiUrl: res.url,
      webuiToken: res.token,
    }
    return { ...res, status: snapshot() }
  }

  return {
    snapshot,
    start,
    cancel,
    refreshProcesses,
    launchQq,
    inject,
    resetWebuiToken,
    dispose() {
      if (abortController) abortController.abort()
      cleanupNotRainMeowStaging(opts?.baseDir)
    },
  }
}
