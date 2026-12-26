export type BiliLink = { id: string; part?: number } | { short: string; part?: number }
const shortHost = /^(?:www\.)?(?:b23\.tv|bili(?:22|23|33|2233)\.cn)$/i
const videoHost = /^(?:(?:www|m|player)\.)?bilibili\.com$/i
const videoId = /^(?:BV[\da-z]{10}|av[1-9]\d{0,17})$/i

export function biliLink(value: string): BiliLink | undefined {
  const source = value.trim()
  if (!source || source.length > 4096 || /[\s\\]/.test(source)) return
  try {
    const raw = videoId.test(source.split('?')[0]) ? 'www.bilibili.com/video/' + source : source
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw.replace(/^\/\//, ''))
    if (url.username || url.password || url.port) return
    const p = url.searchParams.get('p')
    if (p !== null && (!/^[1-9]\d*$/.test(p) || !Number.isSafeInteger(Number(p)))) return
    const part = p ? Number(p) : undefined
    if (shortHost.test(url.hostname) && /^\/[\da-z_-]+\/?$/i.test(url.pathname))
      return { short: 'https://' + url.hostname + url.pathname, part }
    if (!videoHost.test(url.hostname)) return
    const player = ['/blackboard/webplayer/mbplayer.html', '/player.html'].includes(url.pathname)
    const id = player
      ? url.searchParams.get('bvid') || 'av' + (url.searchParams.get('aid') || '')
      : /^\/video\/([^/]+)\/?$/.exec(url.pathname)?.[1]
    if (!id || !videoId.test(id)) return
    return { id: (/^bv/i.test(id) ? 'BV' : 'av') + id.slice(2), part }
  } catch {
    return
  }
}

export function biliShareUrl(value: string) {
  const link = biliLink(value)
  if (!link) return
  const base = 'short' in link ? link.short : 'https://www.bilibili.com/video/' + link.id
  return base + (link.part ? '?p=' + link.part : '')
}
