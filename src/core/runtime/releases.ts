import { compareVersions, developmentManifest } from './update.ts'

export type PackageRelease = { version: string; url: string; sha256: string; size: number }
const cache = new Map<string, { until: number; rows: Promise<any[]> }>()
function timeout(signal?: AbortSignal) {
  const limit = AbortSignal.timeout(12000)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

async function github(repo: string, signal?: AbortSignal) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) throw Error('无效仓库')
  const hit = cache.get(repo)
  if (hit && hit.until > Date.now()) return hit.rows
  const load = async () => {
    const rows = []
    for (let page = 1; page <= 10; page++) {
      const response = await fetch(
        'https://api.github.com/repos/' + repo + '/releases?per_page=100&page=' + page,
        { signal: timeout(signal), redirect: 'error' },
      )
      if (!response.ok) throw Error('GitHub 版本列表暂不可用（' + response.status + '）')
      const data = (await response.json()) as any[]
      if (!Array.isArray(data)) throw Error('发行清单无效')
      rows.push(...data)
      if (data.length < 100) break
    }
    return rows
  }
  if (signal) return load()
  if (cache.size >= 16) cache.delete(cache.keys().next().value!)
  const rows = load().catch((e) => {
    cache.delete(repo)
    throw e
  })
  cache.set(repo, { until: Date.now() + 300000, rows })
  return rows
}
export function packagesOf(
  rows: any[],
  repo: string,
  prefix: string,
  framework = false,
): PackageRelease[] {
  const result: PackageRelease[] = []
  for (const row of rows) {
    if (row.draft || !row.tag_name?.startsWith(prefix)) continue
    const version = row.tag_name.slice(prefix.length)
    if (
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ||
      (framework && !version.startsWith('2.'))
    )
      continue
    const file = framework ? 'aurabot-' + version + '.tgz' : row.tag_name + '.zip'
    const url = 'https://github.com/' + repo + '/releases/download/' + row.tag_name + '/' + file
    const asset = row.assets?.find(
      (a) => a.name === file && a.browser_download_url === url && a.state === 'uploaded',
    )
    if (
      !asset ||
      !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 1 ||
      asset.size > (framework ? 128 : 25) * 1024 * 1024
    )
      continue
    result.push({ version, url, size: asset.size, sha256: asset.digest.slice(7) })
  }
  return result.sort((a, b) => compareVersions(b.version, a.version))
}
export async function frameworkVersions(signal?: AbortSignal) {
  const repo = 'aureth-labs/dsh-aurabot'
  try {
    return packagesOf(await github(repo, signal), repo, 'v', true)
  } catch (error) {
    signal?.throwIfAborted()
    const response = await fetch(developmentManifest, { signal: timeout(signal) })
    if (!response.ok) throw error
    const data = await response.json() as { name: string; releases?: unknown[] }
    if (data.name !== 'dsh-aurabot-qq' || !Array.isArray(data.releases)) throw error
    const versions = packagesOf(data.releases, repo, 'v', true)
    if (!versions.length) throw error
    return versions
  }
}
export async function pluginVersions(entry: { version: string; artifact: { url: string } }) {
  const match =
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/download\/([\w.-]+-v)([^/]+)\/([^/]+)$/.exec(
      entry.artifact.url,
    )
  if (!match || match[3] !== entry.version || match[4] !== match[2] + match[3] + '.zip') return []
  const [, repo, prefix] = match
  return packagesOf(await github(repo), repo, prefix).filter(
    (p) => compareVersions(p.version, entry.version) < 0,
  )
}
