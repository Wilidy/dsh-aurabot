import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import {
  NOTRAINMEOW_MIN_NODE,
  NOTRAINMEOW_DEV_PASSWORD,
  type NotRainMeowLogger,
  type ActiveDaemon,
} from './notrainmeow-types.ts'
import {
  notRainMeowWebuiLink,
  ensureNotRainMeowWebuiTokenBootstrap,
  compareSemver,
  notRainMeowRuntimeDir,
  readMeta,
  writeMeta,
  resolveSystemNode,
} from './notrainmeow-runtime.ts'

export let daemonSingleton: ActiveDaemon | null = null
let daemonStartPromise: Promise<ActiveDaemon> | null = null
let exitHooksInstalled = false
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

    const mediaLoader = new URL('./notrainmeow-media.mjs', import.meta.url)
    const child = spawn(node.binary, ['--import', mediaLoader.href, 'index.mjs'], {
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
        if (line.startsWith('[aurabot-media]')) opts?.log?.warn?.(line)
        else opts?.log?.debug?.(`[notrainmeow] ${line}`)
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

export async function daemonApi<T>(daemon: ActiveDaemon, path: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(20_000)
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const send = async () =>
    fetch(`${daemon.url}${path}`, {
      ...init,
      signal,
      headers: {
        'content-type': 'application/json',
        'x-notrainmeow-token': daemon.token,
        ...(init?.headers || {}),
      },
    })
  let response = await send()
  if (response.status === 401) {
    daemon.token = await loginDaemon(daemon.url, signal)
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
