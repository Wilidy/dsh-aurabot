export const GITHUB_MIRRORS = [
  { id: 'edgeone', label: 'EdgeOne', base: 'https://edgeone.gh-proxy.com/' },
  { id: 'hk', label: '香港', base: 'https://hk.gh-proxy.com/' },
  { id: 'ghproxy', label: 'GH Proxy', base: 'https://gh-proxy.com/' },
  { id: 'llkk', label: 'LLKK', base: 'https://gh.llkk.cc/' },
  { id: 'apifox', label: 'Apifox', base: 'https://web-proxy.apifox.cn/api/v1/request' },
]

/** 自定义镜像适用的下载：全部、仅 GitHub、仅内置协议端（NotRainMeow）。 */
export type CustomMirrorScope = 'all' | 'github' | 'notrainmeow'
export const CUSTOM_MIRROR_SCOPES: CustomMirrorScope[] = ['all', 'github', 'notrainmeow']
export const MAX_CUSTOM_MIRRORS = 8

/**
 * 用户自己填写的镜像地址。
 * - 普通写法（如 https://gh-proxy.example/）：把原地址完整接在后面。
 * - 含 {url}：替换成完整的原地址。
 * - 含 {path}：替换成原地址的路径，用于另一台同步了同一仓库的服务器。
 */
export interface CustomMirror {
  url: string
  scope?: CustomMirrorScope
}

export interface GithubMirrorOptions {
  proxyEnabled?: boolean
  proxies?: string[]
  custom?: CustomMirror[]
}

/** 校验一条自定义镜像，不可用时返回错误说明，可用时返回空串。 */
export function customMirrorProblem(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return '地址为空'
  let url: URL
  try {
    url = new URL(text.replaceAll('{url}', 'x').replaceAll('{path}', '/x'))
  } catch {
    return '不是有效的网址'
  }
  if (url.protocol !== 'https:') return '只支持 https:// 开头的地址'
  if (url.username || url.password) return '地址里不能带账号密码'
  if (text.includes('{url}') && text.includes('{path}')) return '{url} 和 {path} 只能用一个'
  return ''
}

export function normalizeCustomMirrors(raw: unknown): CustomMirror[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: CustomMirror[] = []
  for (const item of raw) {
    const entry = typeof item === 'string' ? { url: item } : item
    if (!entry || typeof entry !== 'object') continue
    const url = typeof entry.url === 'string' ? entry.url.trim() : ''
    if (customMirrorProblem(url)) continue
    const scope: CustomMirrorScope = CUSTOM_MIRROR_SCOPES.includes(entry.scope)
      ? entry.scope
      : 'all'
    const key = scope + ' ' + url
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ url, scope })
    if (out.length >= MAX_CUSTOM_MIRRORS) break
  }
  return out
}

export function proxyOptions(settings: GithubMirrorOptions = {}) {
  const proxies = GITHUB_MIRRORS.filter(
    (p) => !Array.isArray(settings.proxies) || settings.proxies.includes(p.id),
  )
  const custom = normalizeCustomMirrors(settings.custom)
  const options: { proxyEnabled: boolean; proxies: string[]; custom?: CustomMirror[] } = {
    proxyEnabled: settings.proxyEnabled !== false,
    proxies: proxies.map((p) => p.id),
  }
  if (custom.length) options.custom = custom
  return options
}

/** 当前启用、且适用于这类下载的自定义镜像。 */
export function customMirrorsFor(
  settings: GithubMirrorOptions | undefined,
  kind: 'github' | 'notrainmeow',
): CustomMirror[] {
  const selected = proxyOptions(settings)
  if (!selected.proxyEnabled) return []
  return (selected.custom || []).filter((m) => m.scope === 'all' || m.scope === kind)
}

/** 按自定义镜像的写法拼出实际请求地址；拼不出 https 地址时返回空串。 */
export function customMirrorAddress(mirror: CustomMirror | string, target: string | URL): string {
  const base = (typeof mirror === 'string' ? mirror : mirror.url).trim()
  const source = new URL(String(target))
  source.hash = ''
  let address: string
  if (base.includes('{url}')) address = base.replaceAll('{url}', source.href)
  else if (base.includes('{path}'))
    address = base
      .replaceAll('/{path}', '{path}')
      .replaceAll('{path}', source.pathname + source.search)
  else address = (base.endsWith('/') ? base : base + '/') + source.href
  try {
    const url = new URL(address)
    return url.protocol === 'https:' ? url.href : ''
  } catch {
    return ''
  }
}

/** 是否有任何镜像线路可用（内置或自定义）。 */
export function hasMirrorRoute(settings: GithubMirrorOptions | undefined, kind: 'github' | 'notrainmeow' = 'github') {
  const selected = proxyOptions(settings)
  return selected.proxyEnabled && (selected.proxies.length > 0 || customMirrorsFor(settings, kind).length > 0)
}
