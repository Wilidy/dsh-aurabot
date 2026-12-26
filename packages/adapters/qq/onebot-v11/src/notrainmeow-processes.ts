import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { NotRainMeowConflict } from './notrainmeow-types.ts'
import { notRainMeowRuntimeDir, resolveSystemNode } from './notrainmeow-runtime.ts'
import { daemonSingleton } from './notrainmeow-daemon.ts'

let pidUinCache: { at: number; map: Map<number, string> } | null = null
let conflictCache: { at: number; list: NotRainMeowConflict[] } | null = null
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
