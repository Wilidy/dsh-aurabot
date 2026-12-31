import { qqNotRunning } from './login-hints.ts'
import dns from 'node:dns'
import { type GithubMirrorOptions } from '../../../../../src/core/config/github-mirrors.ts'
import {
  NOTRAINMEOW_MIN_NODE,
  type NotRainMeowEnvCheck,
  type NotRainMeowEnvReport,
  type NotRainMeowStatusSnapshot,
  type NotRainMeowLogger,
} from './notrainmeow-types.ts'
import {
  compareSemver,
  notRainMeowRuntimeDir,
  isNotRainMeowInstalled,
  readMeta,
  resolveSystemNode,
} from './notrainmeow-runtime.ts'
import { detectNotRainMeowConflicts } from './notrainmeow-processes.ts'
import { cleanupNotRainMeowStaging, downloadAndInstallNotRainMeow } from './notrainmeow-install.ts'
import {
  daemonSingleton,
  stopNotRainMeowDaemonIfIdle,
  currentNotRainMeowWebui,
  resetNotRainMeowWebuiToken,
  ensureNotRainMeowDaemon,
} from './notrainmeow-daemon.ts'
import {
  listNotRainMeowProcesses,
  launchNotRainMeowQq,
  injectNotRainMeowProcess,
} from './notrainmeow-accounts.ts'

export {
  NOTRAINMEOW_REPO_URL,
  NOTRAINMEOW_RELEASES_API,
  NOTRAINMEOW_MIN_NODE,
  NOTRAINMEOW_DEV_PASSWORD,
  NOTRAINMEOW_DEFAULT_WS_NAME,
  type NotRainMeowEnvCheck,
  type NotRainMeowEnvReport,
  type NotRainMeowRelease,
  type NotRainMeowProcessInfo,
  type NotRainMeowConflict,
  type NotRainMeowStatusSnapshot,
  type NotRainMeowInjectResult,
  type NotRainMeowLogger,
} from './notrainmeow-types.ts'
export {
  qqAvatarUrl,
  notRainMeowWebuiLink,
  ensureNotRainMeowWebuiTokenBootstrap,
  compareSemver,
  notRainMeowRootDir,
  notRainMeowRuntimeDir,
  notRainMeowMetaPath,
  isNotRainMeowInstalled,
} from './notrainmeow-runtime.ts'
export {
  findConflictingProcesses,
  detectNotRainMeowConflicts,
  formatNotRainMeowConflictError,
  detectLoggedInQqUinsByPid,
} from './notrainmeow-processes.ts'
export {
  selectNotRainMeowRelease,
  fetchWithApifoxFallback,
  downloadNotRainMeowZip,
  resolveLatestNotRainMeowRelease,
} from './notrainmeow-download.ts'
export {
  extractNotRainMeowZip,
  cleanupNotRainMeowStaging,
  downloadAndInstallNotRainMeow,
} from './notrainmeow-install.ts'
export {
  retainNotRainMeowRuntime,
  releaseNotRainMeowRuntime,
  activeNotRainMeowRuntimeCount,
  stopNotRainMeowDaemonIfIdle,
  currentNotRainMeowWebui,
  findFreeLocalPort,
  stopNotRainMeowDaemon,
  resetNotRainMeowWebuiToken,
  ensureNotRainMeowDaemon,
} from './notrainmeow-daemon.ts'
export {
  normalizeProcessInfo,
  listNotRainMeowProcesses,
  launchNotRainMeowQq,
  buildOneBotWsConfig,
  provisionNotRainMeowOneBotWs,
  injectNotRainMeowProcess,
  ensureNotRainMeowAccountReady,
} from './notrainmeow-accounts.ts'

try {
  dns.setDefaultResultOrder('ipv4first')
} catch {}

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

export function createNotRainMeowController(opts?: {
  baseDir?: string
  apifox?: typeof fetch
  getGithubOptions?: () => GithubMirrorOptions | undefined
  log?: NotRainMeowLogger
  lookupNickname?: (uin: string) => string | undefined
}) {
  cleanupNotRainMeowStaging(opts?.baseDir)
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
      stage: list.length ? `已检测到 ${list.length} 个 QQ 进程` : qqNotRunning,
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
    if (activeRun && state.phase === 'cancelled') await activeRun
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
            apifox: opts?.apifox,
            mirrors: opts?.getGithubOptions?.(),
            signal: controller.signal,
            onProgress: (info) => {
              if (controller.signal.aborted) return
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
        controller.signal.throwIfAborted()
        const liveWebui = currentNotRainMeowWebui()
        state = {
          ...state,
          phase: 'ready',
          stage: list.length
            ? `已检测到 ${list.length} 个 QQ 进程`
            : qqNotRunning,
          progress: 100,
          error: '',
          webuiUrl: liveWebui.url,
          webuiToken: liveWebui.token,
          processes: list,
          qqDetected: list.length > 0,
        }
      } catch (error) {
        if (controller.signal.aborted) {
          stopNotRainMeowDaemonIfIdle()
          state = {
            ...state,
            phase: 'cancelled',
            stage: '已取消初始化并清理临时文件',
            progress: 0,
            error: '',
          }
        } else {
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
      stopNotRainMeowDaemonIfIdle()
    },
  }
}
