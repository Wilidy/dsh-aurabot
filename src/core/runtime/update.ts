import { developmentManifest, legacyManifest, releaseManifest, releaseRows, withFallback } from './update-index.ts'
export { developmentManifest } from './update-index.ts'
import { frameworkPackages, frameworkRepo as repo, githubRows } from './release-assets.ts'
export { compareVersions } from './release-policy.ts'
import { compareVersions, isCanvas, isStableV2Tag, sameFrameworkChannel } from './release-policy.ts'

const VERSION = /^\d+\.\d+\.\d+(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z.-]+)?$/i

const web = 'https://github.com/' + repo
const api = 'https://api.github.com/repos/' + repo
class InstallerUnavailable extends Error {}

export const validCommit = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v)
type Channel = 'development' | 'stable' | 'source' | 'canvas'
interface Options {
  pkg: { name: string; version: string }
  log?: { debug(...args: unknown[]): void }
  fetchImpl?: typeof fetch
  readJson?: (url: string, signal: AbortSignal) => Promise<unknown>
  sourceHead?: (signal?: AbortSignal) => Promise<string>
  channel?: () => Channel
  commit?: string
}
interface Release {
  ok: boolean
  current: string
  currentCommit: string
  latest: string
  newer: boolean
  channel: Channel
  message?: string
  download?: string
  releases?: string
  commit?: string
  size?: number
  sha256?: string
  changes?: string[]
  count?: number
  switchable?: boolean
}

export function createUpdateChecker({
  pkg, log, sourceHead, readJson, fetchImpl = fetch, channel = () => 'development', commit = '',
}: Options) {
  const currentCommit = validCommit(commit) ? commit : ''
  const cache = new Map<Channel, { until: number; value: Promise<Release> }>()
  async function lookup(mode: Channel, signal?: AbortSignal): Promise<Release> {
    const result: Release = {
      current: pkg.version, currentCommit, latest: '', newer: false, channel: mode, ok: true,
    }
    const read = async (url: string) => {
      const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
      if (readJson) return readJson(url, timeout)
      const response = await fetchImpl(url, {
        signal: timeout, headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'AuraBot-Update' },
      })
      if (!response.ok) throw Error('HTTP ' + response.status)
      return response.json()
    }
    const compare = async (target: string, next: Release) => {
      const range = currentCommit + '...' + target
      const diff = await read(api + '/compare/' + range + '?per_page=10') as {
        status: string; ahead_by: number; commits: { commit: { message: string } }[]
      }
      if (diff.status === 'behind') return { ...result, message: mode === 'source' ? '本地提交领先于 GitHub v2' : '本地提交领先于已验证的开发版' }
      if (diff.status !== 'ahead' || !Number.isSafeInteger(diff.ahead_by) || diff.ahead_by < 1)
        return { ...result, message: mode === 'source' ? '本地历史与 GitHub v2 已分叉，无法自动快进' : '无法确认提交先后，请在全局设置中选择发行版本' }
      return {
        ...next, newer: true, releases: web + '/compare/' + range, count: diff.ahead_by,
        changes: (diff.commits || []).slice(0, 3).map((row) =>
          String(row.commit?.message || '').split('\n')[0].slice(0, 120)).filter(Boolean),
      }
    }
    try {
      if (mode === 'source') {
        if (!currentCommit) return { ...result, ok: false, message: '无法读取本地提交，请检查 Git 和 v2 源码仓库' }
        const sha = await sourceHead?.(signal)
        if (!validCommit(sha)) throw Error('无效的 v2 分支提交')
        result.commit = sha
        if (sha === currentCommit) return { ...result, latest: pkg.version, message: '已是 GitHub v2 最新提交' }
        try {
          const manifest = await read('https://raw.githubusercontent.com/' + repo + '/' + sha + '/package.json') as typeof pkg
          if (manifest.name === pkg.name && VERSION.test(manifest.version)) result.latest = manifest.version
        } catch (error) {
          signal?.throwIfAborted()
          log?.debug('无法读取远端源码版本', String(error))
        }
        try {
          return await compare(sha, { ...result, commit: sha })
        } catch (error) {
          signal?.throwIfAborted()
          log?.debug('GitHub 提交比较失败', String(error))
          return {
            ...result, ok: false, commit: sha, releases: web + '/compare/' + currentCommit + '...' + sha,
            message: 'GitHub v2 提交为 ' + sha.slice(0, 8) + '，暂时无法确认提交先后',
          }
        }
      }
      if (mode === 'canvas') {
        const [asset] = frameworkPackages(await githubRows(repo, read), pkg.version)
        return {
          ...result, latest: asset.version, newer: compareVersions(asset.version, pkg.version) > 0,
          releases: web + '/releases/tag/v' + asset.version, download: asset.url,
          size: asset.size, sha256: asset.sha256,
        }
      }
      if (mode === 'stable') {
        const rows = await withFallback(signal,
          async () => releaseRows(await read(releaseManifest)),
          () => withFallback(signal, async () => {
            const releases = await read(api + '/releases?per_page=100')
            if (!Array.isArray(releases)) throw Error('发行列表格式错误')
            return releases
          }, async () => releaseRows(await read(legacyManifest))),
        )
        const latest = rows
          .filter((r) => !r.draft && !r.prerelease && isStableV2Tag(r.tag_name))
          .map((r) => r.tag_name.slice(1)).sort(compareVersions).at(-1)
        if (!latest) return { ...result, message: '暂无 V2 稳定版' }
        return { ...result, latest, newer: compareVersions(latest, pkg.version) > 0, releases: web + '/releases/tag/v' + latest }
      }
      const snapshot = async (url: string) => {
        const data = await read(url) as {
          name: string; version: string; commit: string; size: number; sha256: string
          installer?: { url: string; size: number; sha256: string }
          history?: { sha: string; subject: string }[]
        }
        const { commit, version, size, sha256 } = data
        if (data.name !== pkg.name || !validCommit(commit) || typeof version !== 'string' ||
            !version.startsWith('2.') || !VERSION.test(version) || !sameFrameworkChannel(pkg.version, version) ||
            !Number.isSafeInteger(size) || size < 1 || size > 128 * 1024 * 1024 ||
            typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
          throw Error('开发版清单格式错误')
        const file = data.installer
        const prefix = web + '/releases/download/'
        if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 128 * 1024 * 1024 ||
            typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
            (file.url !== prefix + 'v' + version + '/aurabot-' + version + '.tgz' &&
             file.url !== prefix + 'v2-development/aurabot-' + file.sha256 + '.tgz'))
          throw new InstallerUnavailable('开发版预编译包尚未就绪或校验信息无效，请稍后重新检查')
        return { ...data, installer: file }
      }
      const data = await withFallback(signal, () => snapshot(developmentManifest), () => snapshot(legacyManifest))
      const { commit: target, version, installer } = data
      result.latest = version
      result.commit = target
      const next = {
        ...result, latest: version, commit: target, size: installer.size, sha256: installer.sha256,
        download: installer.url,
        releases: web + '/commit/' + target,
      }
      if (target === currentCommit) return { ...next, message: '已是最新开发版' }
      if (compareVersions(version, pkg.version) < 0)
        return { ...result, message: '本地版本领先于已验证的开发版' }
      if (!currentCommit)
        return { ...next, switchable: true, message: '当前包没有提交标识，可手动切换至已验证的开发版' }
      const range = currentCommit + '...' + target
      const history = Array.isArray(data.history) ? data.history : []
      const index = history.findIndex((row) => row?.sha === currentCommit)
      if (history[0]?.sha === target && index > 0)
        return {
          ...next, newer: true, releases: web + '/compare/' + range, count: index,
          changes: history.slice(0, Math.min(3, index)).map((row) =>
            String(row?.subject || '').slice(0, 120)).filter(Boolean),
        }
      return await compare(target, next)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof InstallerUnavailable) return { ...result, ok: false, message: error.message }
      log?.debug('GitHub 更新检查失败', String(error))
      return { ...result, ok: false, message: '暂时无法检查更新，请检查 GitHub 连接后重试' }
    }
  }
  return async function check({ force = false, signal }: { force?: boolean; signal?: AbortSignal } = {}) {
    const requested = channel()
    const mode = requested !== 'source' && isCanvas(pkg.version) ? 'canvas' : requested
    if (signal) return lookup(mode, signal)
    const old = cache.get(mode)
    if (old && (old.until === Infinity || (!force && old.until > Date.now()))) return old.value
    const entry = { until: Infinity, value: lookup(mode) }
    cache.set(mode, entry)
    const result = await entry.value
    entry.until = Date.now() + (result.ok ? 30 * 60_000 : 60_000)
    return result
  }
}

export function changelogSection(text: string, version: string) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.match(/^##\s+v?([^\s]+)(?:\s|$)/)?.[1] === version)
  if (start < 0) return ''
  const end = lines.findIndex((line, i) => i > start && /^##\s/.test(line))
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim()
}
