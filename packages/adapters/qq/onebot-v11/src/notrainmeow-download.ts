import { apifoxFetch } from '../../../../../src/core/net/apifox.ts'
import { proxyOptions, type GithubMirrorOptions } from '../../../../../src/core/config/github-mirrors.ts'
import { NOTRAINMEOW_RELEASES_API, NOTRAINMEOW_LATEST_API, type NotRainMeowRelease, MAX_ZIP_BYTES } from './notrainmeow-types.ts'

const DIRECT_HEADSTART_MS = 2500
const DIRECT_STALL_CHECK_MS = 3500
const DIRECT_MIN_BYTES_PER_SEC = 64 * 1024

function networkReason(error: unknown): string {
  if (!(error instanceof Error)) return '网络请求失败'
  const code = (error.cause as { code?: string })?.code
  if (error.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '请求超时'
  if (code === 'ECONNRESET') return '连接被重置'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败'
  if (error.message === 'fetch failed') return '连接失败' + (code ? '（' + code + '）' : '')
  return error.message
}

function requestError(error: unknown, routes: string[]) {
  if (!(error instanceof AggregateError)) return error
  return new Error(error.errors.map((e, i) => routes[i] + '：' + networkReason(e)).join('，'))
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

export async function fetchWithApifoxFallback<T>(
  url: string,
  accept: (response: Response, viaApifox: boolean) => Promise<T>,
  opts?: {
    mirrors?: GithubMirrorOptions
    signal?: AbortSignal
    apifox?: typeof fetch
    fetcher?: typeof fetch
    timeoutMs?: number
    retries?: number
  },
): Promise<T> {
  const fetcher = opts?.fetcher ?? fetch
  const selected = proxyOptions(opts?.mirrors)
  const useApifox = selected.proxyEnabled && selected.proxies.includes('apifox')
  const timeoutMs = opts?.timeoutMs ?? 20000
  const maxAttempts = Math.max(1, (opts?.retries ?? 1) + 1)
  opts?.signal?.throwIfAborted()

  const runOnce = async () => {
    const stops: AbortController[] = []
    let winner: AbortController | undefined
    const run = async (address: string, init: RequestInit, viaApifox: boolean) => {
      const stop = new AbortController()
      stops.push(stop)
      const signals: AbortSignal[] = [stop.signal]
      if (opts?.signal) signals.push(opts.signal)
      if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
      const signal = AbortSignal.any(signals)
      try {
        const response = viaApifox
          ? await (opts?.apifox ?? apifoxFetch.bind(null, fetcher))(address, { ...init, signal })
          : await fetcher(address, { ...init, signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)

        const result = await accept(response, viaApifox)
        signal.throwIfAborted()
        return { result, stop }
      } catch (error) {
        stop.abort()
        throw error
      }
    }

    const tasks: Array<Promise<{ result: T; stop: AbortController }>> = []
    if (useApifox) tasks.push(run(url, {}, true))
    tasks.push(
      run(
        url,
        {
          method: 'GET',
          headers: { accept: '*/*' },
        },
        false,
      ),
    )

    try {
      const first = await Promise.any(tasks)
      winner = first.stop
      return first.result
    } catch (error) {
      opts?.signal?.throwIfAborted()
      throw requestError(error, useApifox ? ['Apifox', '直连'] : ['直连'])
    } finally {
      for (const stop of stops) if (stop !== winner) stop.abort()
    }
  }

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
    apifox?: typeof fetch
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
      const response = viaApifox
          ? await (opts?.apifox ?? apifoxFetch.bind(null, fetcher))(address, { ...init, signal })
          : await fetcher(address, { ...init, signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const headerLen = Number(response.headers.get('content-length') || 0)
      const total = expectedTotal || headerLen
      const limit = Math.min(expectedTotal || MAX_ZIP_BYTES, MAX_ZIP_BYTES)
      if (headerLen > MAX_ZIP_BYTES || total > MAX_ZIP_BYTES) throw new Error('协议端压缩包过大')
      if (!response.body) throw new Error('协议端下载返回了空响应')
      const reader = response.body.getReader()
      const stopReading = () => { void reader.cancel().catch(() => {}) }
      signal.addEventListener('abort', stopReading, { once: true })
      try {
        signal.throwIfAborted()
        const chunks: Buffer[] = []
        let downloaded = 0
        while (true) {
          const { done, value } = await reader.read()
          signal.throwIfAborted()
          if (done) break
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
      } finally {
        signal.removeEventListener('abort', stopReading)
        reader.releaseLock()
      }
    } catch (error) {
      stop.abort()
      throw error
    }
  }

  const directStop = new AbortController()
  let directBytes = 0
  const direct = runCandidate(
    url,
    { method: 'GET', headers: { accept: '*/*' } },
    false,
    directStop,
    (bytes) => {
      directBytes = bytes
    },
  )
  if (!useApifox) return direct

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
  const proxy = fallback.then(() => {
    clearTimeout(sampling)
    proxyStop.signal.throwIfAborted()
    opts?.signal?.throwIfAborted()
    return runCandidate(url, {}, true, proxyStop)
  })
  try {
    return await Promise.any([direct, proxy])
  } catch (error) {
    opts?.signal?.throwIfAborted()
    throw requestError(error, ['直连', 'Apifox'])
  } finally {
    clearTimeout(headstart)
    clearTimeout(sampling)
    directStop.abort()
    proxyStop.abort()
    startProxy()
  }
}

export async function resolveLatestNotRainMeowRelease(opts?: {
  mirrors?: GithubMirrorOptions
  signal?: AbortSignal
  apifox?: typeof fetch
  fetcher?: typeof fetch
  apiUrl?: string
  onRetry?: (reason: string) => void
}): Promise<NotRainMeowRelease> {
  const query = (url: string) => fetchWithApifoxFallback(url, async response => {
    const text = await response.text()
    if (!text.trim()) throw new Error('版本接口返回空响应')
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error('版本接口返回的数据格式无效')
    }
    const picked = selectNotRainMeowRelease(Array.isArray(data) ? data : [data])
    if (!picked) throw new Error('未在 Release 中找到内置协议端压缩包')
    return picked
  }, { ...opts, timeoutMs: 12000, retries: 0 })

  try {
    return await query(opts?.apiUrl || NOTRAINMEOW_RELEASES_API)
  } catch (error) {
    opts?.signal?.throwIfAborted()
    opts?.onRetry?.(networkReason(error))
  }
  try {
    return await query(opts?.apiUrl || NOTRAINMEOW_LATEST_API)
  } catch (error) {
    opts?.signal?.throwIfAborted()
    const host = new URL(opts?.apiUrl || NOTRAINMEOW_LATEST_API).hostname
    throw new Error(`无法获取 NotRainMeow 版本信息（${networkReason(error)}）。请检查到 ${host} 的网络连接后重试，或改用手动连接。`)
  }
}
