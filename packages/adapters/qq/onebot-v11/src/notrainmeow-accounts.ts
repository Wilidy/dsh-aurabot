import { AdapterSetupError } from '../../../../../src/core/bot/adapter/setup-error.ts'
import { qqNotRunning, qqNotLoggedIn, qqNotConnected, qqWrongAccount } from './login-hints.ts'
import { randomBytes } from 'node:crypto'
import { type GithubMirrorOptions } from '../../../../../src/core/config/github-mirrors.ts'
import {
  NOTRAINMEOW_DEFAULT_WS_NAME,
  type NotRainMeowProcessInfo,
  type NotRainMeowInjectResult,
  type NotRainMeowLogger,
  type ActiveDaemon,
} from './notrainmeow-types.ts'
import {
  qqAvatarUrl,
  notRainMeowWebuiLink,
  isNotRainMeowInstalled,
  readMeta,
  writeMeta,
} from './notrainmeow-runtime.ts'
import {
  detectNotRainMeowConflicts,
  formatNotRainMeowConflictError,
  detectLoggedInQqUinsByPid,
} from './notrainmeow-processes.ts'
import { downloadAndInstallNotRainMeow } from './notrainmeow-install.ts'
import { daemonSingleton, findFreeLocalPort, ensureNotRainMeowDaemon, daemonApi } from './notrainmeow-daemon.ts'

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

export function processRows(data: { list?: unknown[]; ok?: boolean; success?: boolean }) {
  if (!Array.isArray(data?.list) || data.ok === false || data.success === false)
    throw Error('无法读取本机 QQ 进程列表')
  const rows = data.list.map(normalizeProcessInfo)
    .filter((item): item is NotRainMeowProcessInfo => Boolean(item))
  if (data.list.length && !rows.length) throw Error('未能识别本机 QQ 进程信息')
  return rows
}

// On a dropped connection read the existing daemon only. A failed probe cannot
// establish that QQ is absent and must not hide the actual gateway failure.
export async function probeLocalQQ(signal: AbortSignal) {
  const daemon = daemonSingleton
  if (!daemon) return
  const data = await daemonApi<{ list?: unknown[] }>(daemon, '/api/processes', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
  })
  if (daemon !== daemonSingleton) return
  return processRows(data).length ? '' : qqNotRunning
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
  const rows = processRows(data)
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
  preferred?: { wsUrl?: string; wsToken?: string; baseDir?: string; signal?: AbortSignal },
): Promise<{ wsUrl: string; wsToken: string }> {
  let existing: Record<string, any> | undefined
  try {
    const res = await daemonApi<{ config?: Record<string, any> }>(
      daemon,
      `/api/config/${encodeURIComponent(uin)}`,
      { method: 'GET', signal: preferred?.signal },
    )
    existing = res?.config
  } catch (error) {
    preferred?.signal?.throwIfAborted()
    if (error instanceof Error && error.name === 'TimeoutError') throw error
  }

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
      signal: preferred?.signal,
      body: JSON.stringify(nextConfig),
    })
  }

  const failed = (res: Awaited<ReturnType<typeof applyConfig>>) =>
    res?.applied === false || (Array.isArray(res?.errors) && res.errors.some(
      (item) =>
        item?.name === NOTRAINMEOW_DEFAULT_WS_NAME ||
        String(item?.error || item?.message || '').includes(`:${port}`),
    ))
  if (failed(await applyConfig(port))) {
    port = await findFreeLocalPort()
    if (failed(await applyConfig(port)))
      throw new Error('内置协议端未能启用 OneBot WebSocket，换用空闲端口后仍失败，请检查内置协议端日志')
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

  const ws = await provisionNotRainMeowOneBotWs(daemon, info.uin, {
    baseDir: opts?.baseDir,
    signal: opts?.signal,
  })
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
  apifox?: typeof fetch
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
      apifox: opts.apifox,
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
    throw new AdapterSetupError(qqNotRunning)
  }

  const expectedSelfId = String(opts.selfId || '').trim()
  let target = expectedSelfId
    ? processes.find((item) => item.uin === expectedSelfId) ||
      (processes.length === 1 && !processes[0].uin ? processes[0] : undefined)
    : processes.find((item) => item.injected && item.uin) ||
      (processes.length === 1 ? processes[0] : undefined)

  if (expectedSelfId && !target) {
    throw new AdapterSetupError(qqNotLoggedIn)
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
  }
  if (target) {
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
      if (!refreshed.length) throw new AdapterSetupError(qqNotRunning)
      const match = refreshed.find((item) => item.pid === target?.pid)
      if (match) target = match
    }
  }

  if (!target?.connected || !target.uin || !/^\d+$/.test(target.uin))
    throw new AdapterSetupError(qqNotConnected)
  if (expectedSelfId && target.uin !== expectedSelfId)
    throw new AdapterSetupError(qqWrongAccount)
  const uin = target.uin
  const ws = await provisionNotRainMeowOneBotWs(daemon, uin, {
    baseDir: opts.baseDir,
    signal: opts.signal,
    wsUrl: opts.wsUrl,
    wsToken: opts.wsToken,
  })
  return {
    wsUrl: ws.wsUrl,
    wsToken: ws.wsToken,
    daemonUrl: notRainMeowWebuiLink(daemon.url, daemon.token),
  }
}
