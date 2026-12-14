const VERSION = /^\d+\.\d+\.\d+(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z.-]+)?$/i

export function compareVersions(a: string, b: string) {
  const parts = (v: string) =>
    String(v ?? '')
      .split('+', 1)[0]
      .match(/^(\d+)\.(\d+)\.(\d+)(?:-(.*))?$/)
  const left = parts(a),
    right = parts(b)
  if (!left || !right) return 0
  for (let i = 1; i <= 3; i++) {
    const diff = Number(left[i]) - Number(right[i])
    if (diff) return diff
  }
  if (!left[4] || !right[4]) return Number(!left[4]) - Number(!right[4])
  const x = left[4].split('.'),
    y = right[4].split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    const xn = /^\d+$/.test(x[i]),
      yn = /^\d+$/.test(y[i])
    if (xn && yn) return Number(x[i]) - Number(y[i])
    if (xn !== yn) return xn ? -1 : 1
    return x[i] < y[i] ? -1 : 1
  }
  return x.length - y.length
}

const repo = 'aureth-labs/dsh-aurabot'
const web = 'https://github.com/' + repo
const api = 'https://api.github.com/repos/' + repo
export const developmentManifest = web + '/releases/download/v2-development/development.json'
export const validCommit = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v)
type Channel = 'development' | 'stable'
interface Options {
  pkg: { name: string; version: string }
  log?: { debug(...args: unknown[]): void }
  fetchImpl?: typeof fetch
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
  pkg, log, fetchImpl = fetch, channel = () => 'development', commit = '',
}: Options) {
  const currentCommit = validCommit(commit) ? commit : ''
  const cache = new Map<Channel, { until: number; value: Promise<Release> }>()
  async function lookup(mode: Channel, signal?: AbortSignal): Promise<Release> {
    const result: Release = {
      current: pkg.version, currentCommit, latest: '', newer: false, channel: mode, ok: true,
    }
    const read = async (url: string) => {
      const response = await fetchImpl(url, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000), headers: { 'Cache-Control': 'no-cache' },
      })
      if (!response.ok) throw Error('HTTP ' + response.status)
      return response.json()
    }
    try {
      if (mode === 'stable') {
        const rows = await read(api + '/releases?per_page=100') as { tag_name: string; draft: boolean; prerelease: boolean }[]
        const latest = rows
          .filter((r) => !r.draft && !r.prerelease && /^v2\.\d+\.\d+$/.test(r.tag_name))
          .map((r) => r.tag_name.slice(1)).sort(compareVersions).at(-1)
        if (!latest) return { ...result, message: '暂无 V2 正式版' }
        return { ...result, latest, newer: compareVersions(latest, pkg.version) > 0, releases: web + '/releases/tag/v' + latest }
      }
      const data = await read(developmentManifest) as {
        name: string; version: string; commit: string; size: number; sha256: string
        history?: { sha: string; subject: string }[]
      }
      const { commit: target, version, size, sha256 } = data
      if (data.name !== pkg.name || !validCommit(target) || typeof version !== 'string' ||
          !version.startsWith('2.') || !VERSION.test(version) ||
          !Number.isSafeInteger(size) || size < 1 || size > 128 * 1024 * 1024 ||
          typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
        throw Error('开发版清单格式错误')
      const next = {
        ...result, latest: version, commit: target, size, sha256,
        download: web + '/archive/' + target + '.tar.gz',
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
      const diff = await read(api + '/compare/' + range + '?per_page=10') as {
        status: string; ahead_by: number; commits: { commit: { message: string } }[]
      }
      if (diff.status === 'behind') return { ...result, message: '本地提交领先于已验证的开发版' }
      if (diff.status !== 'ahead' || !Number.isSafeInteger(diff.ahead_by) || diff.ahead_by < 1)
        return { ...result, message: '无法确认提交先后，请在全局设置中选择发行版本' }
      return {
        ...next, newer: true, releases: web + '/compare/' + range, count: diff.ahead_by,
        changes: (diff.commits || []).slice(0, 3).map((row) =>
          String(row.commit?.message || '').split('\n')[0].slice(0, 120)).filter(Boolean),
      }
    } catch (error) {
      signal?.throwIfAborted()
      log?.debug('GitHub 更新检查失败', String(error))
      return { ...result, ok: false, message: '暂时无法检查更新，请检查 GitHub 连接后重试' }
    }
  }
  return async function check({ force = false, signal }: { force?: boolean; signal?: AbortSignal } = {}) {
    const mode = channel()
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
