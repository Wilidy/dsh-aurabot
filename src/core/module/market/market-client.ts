import { storageBase } from '../../store/version-root.ts'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AurabotConfig } from '../../config/index.ts'
import type { AreaLogger } from '../../support/log/logger.ts'
import {
  parseCatalog,
  REGISTRY_URL,
  PAGES_URL,
  LOCAL_REGISTRY,
  type CommunityIndex,
  type CommunityModuleEntry,
} from './catalog.ts'
import { fetchMarketBytes, proxyOptions } from './transport.ts'
import { readZip } from './zip.ts'

export function failure(error: unknown) {
  return {
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  }
}

interface ModuleStatus {
  userDir?: string
  localDevelopment?: boolean
  startupFailed?: boolean
  instances?: { id: string; error?: string; startupFailed?: boolean }[]
  id: string
  name: string
  enabled?: boolean
  error?: string
  description?: string
}
interface MarketModules {
  services?: { get(id: string): unknown }
  isBuiltinAdapter?(id: string): boolean
  status(): ModuleStatus[]
  sync(): Promise<unknown>
  stop(id: string, options?: { resetSource?: boolean }): unknown
}
export interface CommunityDeps {
  httpTransport?(): import('../../net/github-download.ts').DownloadTransport
  mods: MarketModules
  getConfig(): AurabotConfig
  setConfig(config: AurabotConfig): void
  log: AreaLogger
  version: string
  registryUrl?: string
  fetcher?: typeof fetch
  retryMs?: number
}
interface Progress {
  id: string
  name: string
  stage: 'index' | 'download' | 'install' | 'start'
  received: number
  total: number
}

export function directory(path: string) {
  mkdirSync(path, { recursive: true })
  if (!lstatSync(path).isDirectory()) throw new Error('插件目录不能是链接')
}

export const localMarketDir = () => storageBase() + '.market-local'
export const localMarketAvailable = () => existsSync(join(localMarketDir(), 'market.json'))

export async function readLocalMarketFile(relative: string, limit: number) {
  const file = join(localMarketDir(), relative)
  if ((await stat(file)).size > limit) throw Error('本机市场文件超过索引大小限制')
  return readFile(file)
}

export function createMarketClient({
  getConfig, log, registryUrl, httpTransport, fetcher = fetch, retryMs = 1000,
}: CommunityDeps) {
  let cache: { at: number; url: string; index: CommunityIndex } | undefined
  let busy = false
  let progress: Progress | null = null
  const registry = () =>
    registryUrl ||
    String(
      getConfig().ext?.market?.registryUrl || process.env.AURABOT_REGISTRY_URL || REGISTRY_URL,
    ).trim()
  const indexUrls = (url: string) => {
    const clean = url.replace(/\/+$/, '')
    if (
      !registryUrl &&
      !process.env.AURABOT_REGISTRY_URL &&
      (clean === REGISTRY_URL || clean === PAGES_URL)
    )
      return [REGISTRY_URL, PAGES_URL]
    return [url]
  }

  const transport = () =>
    httpTransport?.() ?? { fetcher, mirrors: proxyOptions(getConfig().github) }
  async function loadIndex(force: boolean, url = registry()) {
    const { fetcher: request, mirrors: options } = transport()
    const urls = indexUrls(url)
    const key = JSON.stringify([urls, options])
    if (!force && cache?.url === key && Date.now() - cache.at < 300_000) return cache.index
    const parse = (bytes: Buffer) => {
      const parsed = parseCatalog(JSON.parse(bytes.toString('utf8')))
      if (
        urls.length > 1 &&
        !parsed.entries.length &&
        !parsed.personas?.length &&
        !parsed.scripts?.length
      )
        throw Error('市场返回空索引')
      return parsed
    }
    const read = () =>
      url === LOCAL_REGISTRY
        ? readLocalMarketFile('market.json', 4 * 1024 * 1024)
        : fetchMarketBytes(request, urls, options, 'index', 20_000, 4 * 1024 * 1024, parse)
    let bytes: Buffer
    try {
      bytes = await read()
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      await new Promise((done) => setTimeout(done, retryMs))
      bytes = await read()
    }
    const index = parse(bytes)
    cache = { index, url: key, at: Date.now() }
    return index
  }

  async function download(entry: CommunityModuleEntry, registryUrl: string, quiet = false) {
    const { url, size, sha256 } = entry.artifact
    if (!quiet) progress = {
      id: entry.id,
      name: entry.displayName || entry.name,
      stage: 'download',
      total: size,
      received: 0,
    }
    const verify = (data: Buffer) => {
      if (data.length !== size || createHash('sha256').update(data).digest('hex') !== sha256)
        throw Error('安装包校验失败：大小或 SHA-256 与索引不符')
    }
    if (registryUrl === LOCAL_REGISTRY) {
      const bytes = await readLocalMarketFile(join('artifacts', sha256 + '.zip'), size)
      verify(bytes)
      return readZip(bytes)
    }
    const mirror = entry.artifact.mirror
    const cleanRegistry = registryUrl.replace(/\/+$/, '')
    const urls = mirror
      ? cleanRegistry === REGISTRY_URL || cleanRegistry === PAGES_URL
        ? [new URL(mirror, REGISTRY_URL).href, new URL(mirror, PAGES_URL).href, url]
        : [new URL(mirror, registryUrl).href, url]
      : [url]
    const { fetcher: request, mirrors } = transport()
    const bytes = await fetchMarketBytes(
      request,
      urls,
      mirrors,
      'archive',
      120_000,
      size,
      verify,
      (received) => {
        if (!quiet && progress?.stage === 'download')
          progress.received = Math.max(progress.received, received)
      },
    )
    return readZip(bytes)
  }

  async function exclusive(
    action: () => Promise<{ ok: boolean; message: string; archive?: string }>,
  ) {
    if (busy) return { ok: false, message: '上一个操作还没做完，稍等' }
    busy = true
    try {
      return await action()
    } catch (error) {
      const result = failure(error)
      log.warn('模块市场操作失败：', result.message)
      return result
    } finally {
      busy = false
      progress = null
    }
  }

  return {
    registry, transport, loadIndex, download, exclusive,
    get progress() { return progress },
    set progress(value: Progress | null) { progress = value },
  }
}

export type MarketClient = ReturnType<typeof createMarketClient>
