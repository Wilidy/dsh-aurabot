import {
  GITHUB_MIRRORS,
  customMirrorAddress,
  customMirrorsFor,
  proxyOptions,
  type GithubMirrorOptions,
} from '../config/github-mirrors.ts'

export type DownloadFetch = (url: string, init: RequestInit) => Promise<Response>
export interface DownloadTransport {
  fetcher: DownloadFetch
  mirrors: GithubMirrorOptions
  mirrorOnly?: boolean
}

function publicFile(url: URL, init: RequestInit) {
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    (init.method || 'GET').toUpperCase() !== 'GET' ||
    init.body != null ||
    init.credentials === 'include' ||
    (init.redirect && init.redirect !== 'follow') ||
    init.referrer
  )
    return false

  for (const [key] of new Headers(init.headers)) {
    if (!['accept', 'cache-control'].includes(key)) return false
  }
  for (const [key, value] of url.searchParams) {
    if (!['download', 'raw'].includes(key) || !['1', 'true'].includes(value)) return false
  }
  switch (url.hostname) {
    case 'raw.githubusercontent.com':
      return /^\/[^/]+\/[^/]+\/[^/]+\/.+/.test(url.pathname)
    case 'gist.githubusercontent.com':
      return /^\/[^/]+\/[^/]+\/raw(?:\/|$)/.test(url.pathname)
    case 'codeload.github.com':
      return /^\/[^/]+\/[^/]+\/(?:zip|tar\.gz|legacy\.tar\.gz|legacy\.zip)\/.+/.test(url.pathname)
    case 'github.com':
      return (
        /^\/[^/]+\/[^/]+\/(?:raw\/|archive\/|releases\/(?:download\/[^/]+|latest\/download)\/).+/.test(
          url.pathname,
        ) ||
        (/^\/[^/]+\/[^/]+\/blob\/[^/]+\/.+/.test(url.pathname) &&
          ['true', '1'].includes(url.searchParams.get('raw') || ''))
      )
    default:
      return false
  }
}

export async function githubDownload<T>(
  { fetcher, mirrors, mirrorOnly }: DownloadTransport,
  url: string,
  init: RequestInit,
  accept: (response: Response, mirrored: boolean, racing: boolean) => Promise<T>,
  directUrl = url,
): Promise<T> {
  const selected = proxyOptions(mirrors)
  const custom = customMirrorsFor(mirrors, 'github')
  const target = new URL(url)
  init.signal?.throwIfAborted()
  if (
    !selected.proxyEnabled ||
    (!selected.proxies.length && !custom.length) ||
    !publicFile(target, init)
  ) {
    if (mirrorOnly) throw Error('回退需要 GitHub 镜像，请在全局设置中启用至少一条线路。')
    return accept(await fetcher(directUrl, init), false, false)
  }

  target.hash = ''
  const stops: AbortController[] = []
  let winner: AbortController | undefined
  const attempt = async (address: string, options: RequestInit, mirrored: boolean) => {
    const stop = new AbortController()
    stops.push(stop)
    const signal = init.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal
    try {
      const result = await accept(await fetcher(address, { ...options, signal }), mirrored, true)
      signal.throwIfAborted()
      return { result, stop }
    } catch (error) {
      stop.abort()
      throw error
    }
  }
  const tasks = mirrorOnly ? [] : [attempt(directUrl, init, false)]
  for (const mirror of GITHUB_MIRRORS.filter((row) => selected.proxies.includes(row.id))) {
    const headers = new Headers(init.headers)
    if (mirror.id === 'apifox') {
      headers.set('api-u', target.href)
      headers.set('api-o0', 'method=GET')
      headers.set('content-type', 'application/json')
      tasks.push(attempt(mirror.base, { ...init, headers, method: 'POST', body: '{}' }, true))
    } else tasks.push(attempt(mirror.base + target.href, { ...init, headers }, true))
  }
  for (const mirror of custom) {
    const address = customMirrorAddress(mirror, target)
    if (address) tasks.push(attempt(address, { ...init, headers: new Headers(init.headers) }, true))
  }
  if (!tasks.length) throw Error('没有可用的镜像线路，请检查全局设置中的自定义镜像地址。')
  try {
    const first = await Promise.any(tasks)
    winner = first.stop
    return first.result
  } catch (error) {
    init.signal?.throwIfAborted()
    throw error instanceof AggregateError ? error.errors[0] : error
  } finally {
    for (const stop of stops) if (stop !== winner) stop.abort()
  }
}
