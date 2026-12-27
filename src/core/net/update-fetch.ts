import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Dispatcher1Wrapper, EnvHttpProxyAgent } from 'undici'
import { GITHUB_MIRRORS, proxyOptions, type GithubMirrorOptions } from '../config/github-mirrors.ts'
import { isUpdatePage } from '../runtime/update-index.ts'
import { githubDownload, type DownloadFetch } from './github-download.ts'

const run = promisify(execFile)
let cached: { until: number; value: Promise<string> } | undefined

async function desktopProxy() {
  try {
    if (process.platform === 'win32') {
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      const read = async (field: string) =>
        (await run('reg.exe', ['query', key, '/v', field], { windowsHide: true, timeout: 2000 }))
          .stdout
      if (!/REG_DWORD\s+0x1\b/.test(await read('ProxyEnable'))) return ''
      const value = (await read('ProxyServer')).match(/REG_SZ\s+(.+)/)?.[1]?.trim() || ''
      return value.includes('=') ? value.match(/(?:^|;)\s*https=([^;]+)/i)?.[1] || '' : value
    }
    if (process.platform === 'darwin') {
      const { stdout } = await run('/usr/sbin/scutil', ['--proxy'], { timeout: 2000 })
      const host = stdout.match(/HTTPSProxy\s*:\s*(\S+)/)?.[1]
      const port = stdout.match(/HTTPSPort\s*:\s*(\d+)/)?.[1]
      if (host && port && /HTTPSEnable\s*:\s*1/.test(stdout)) return host + ':' + port
    }
  } catch {}
  return ''
}

export async function updateProxy() {
  const env = process.env
  const address =
    env.https_proxy ||
    env.HTTPS_PROXY ||
    env.http_proxy ||
    env.HTTP_PROXY ||
    env.all_proxy ||
    env.ALL_PROXY
  if (!address && (!cached || cached.until < Date.now()))
    cached = { until: Date.now() + 15000, value: desktopProxy() }
  const value = (address || (await cached?.value) || '').trim()
  if (!value) return ''
  return value.includes('://') ? value : 'http://' + value
}

let current: { address: string; agent: Dispatcher1Wrapper } | undefined
export function updateFetch(fetcher: DownloadFetch): DownloadFetch {
  return async (url, init) => {
    const address = await updateProxy()
    init.signal?.throwIfAborted()
    if (!address) return fetcher(url, init)
    if (!/^https?:\/\//i.test(address)) throw Error('更新代理请使用 HTTP 或 HTTPS 地址。')
    if (current?.address !== address) {
      const agent = new Dispatcher1Wrapper(new EnvHttpProxyAgent({ httpsProxy: address, httpProxy: address }))
      void current?.agent.close()
      current = { address, agent }
    }
    const options = { ...init, dispatcher: current.agent }
    return fetcher(url, options)
  }
}

export function updateTransport(mirrors: GithubMirrorOptions = {}, fetcher: DownloadFetch = fetch) {
  return { mirrors, fetcher: updateFetch(fetcher), mirrorOnly: proxyOptions(mirrors).proxyEnabled }
}

export function manualDownload(mirrors: GithubMirrorOptions, url: string) {
  const selected = proxyOptions(mirrors)
  if (!selected.proxyEnabled) return url
  const mirror = GITHUB_MIRRORS.find((m) => selected.proxies.includes(m.id))
  return (mirror || GITHUB_MIRRORS[0]).base + url
}

export function updateJson(
  url: string,
  signal: AbortSignal,
  mirrors: GithubMirrorOptions = {},
  fetcher: DownloadFetch = fetch,
) {
  if (isUpdatePage(url)) {
    return updateFetch(fetcher)(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
      headers: { 'Cache-Control': 'no-cache' },
      redirect: 'error',
    }).then((response) => {
      if (!response.ok) throw Error('Pages HTTP ' + response.status)
      return response.json()
    })
  }
  return githubDownload(
    updateTransport(mirrors, fetcher),
    url,
    { signal, headers: { 'Cache-Control': 'no-cache' } },
    async (response) => {
      if (!response.ok) throw Error('HTTP ' + response.status)
      return response.json()
    },
  )
}
