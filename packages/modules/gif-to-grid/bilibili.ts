import { biliLink } from '../../../src/core/message/media/bili-link.ts'
import { fetchImage } from '../../../src/core/net/index.ts'
import type { VideoCue } from '../../sdk/aurabot.js'

const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0' }
export class BiliError extends Error {}

export async function resolveShare(input: string, signal: AbortSignal, request = fetch) {
  let link = biliLink(input)
  const part = link?.part
  for (let hop = 0; link && 'short' in link && hop < 4; hop++) {
    const res = await request(link.short, { headers, signal, redirect: 'manual' })
    await res.body?.cancel()
    const location = res.headers.get('location')
    if (!location || res.status < 300 || res.status >= 400)
      throw new BiliError('B 站短链无法展开。')
    link = biliLink(new URL(location, link.short).href)
  }
  if (!link || !('id' in link)) throw new BiliError('请提供 B 站视频链接、b23.tv 短链或 BV 号。')
  return { id: link.id, part: part ?? link.part ?? 1 }
}

export async function downloadBili(
  video: { id: string; part: number },
  maxBytes: number,
  signal: AbortSignal,
  request = fetch,
  read = fetchImage,
  onPart?: (cid: number) => void,
) {
  const key = video.id.startsWith('BV') ? 'bvid' : 'aid'
  async function api<T>(path: string, extra: Record<string, string> = {}): Promise<T> {
    const query = new URLSearchParams({
      [key]: key === 'bvid' ? video.id : video.id.slice(2),
      ...extra,
    })
    const res = await request('https://api.bilibili.com/x/' + path + '?' + query, {
      signal,
      headers,
      redirect: 'error',
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new BiliError('B 站接口返回 HTTP ' + res.status + '，暂时无法读取。')
    }
    const result = (await res.json()) as { code: number; data?: T }
    if (result?.code !== 0 || !result.data)
      throw new BiliError('无法读取该公开视频，请确认链接和访问权限。')
    return result.data
  }
  const info = await api<{ cid: number; pages?: { cid: number }[] }>('web-interface/view')
  const cid = info.pages?.[video.part - 1]?.cid ?? (video.part === 1 ? info.cid : undefined)
  if (!Number.isSafeInteger(cid) || cid < 1) throw new BiliError('未找到指定分 P。')
  onPart?.(cid)
  for (const qn of ['32', '16']) {
    const play = await api<{ is_preview?: number; durl?: { url: string; size: number }[] }>(
      'player/playurl',
      { cid: String(cid), qn, fnval: '1', platform: 'html5' },
    )
    if (Number(play.is_preview)) throw new BiliError('该视频只提供试看，无法读取完整画面。')
    if (!Array.isArray(play.durl) || play.durl.length !== 1) continue
    const file = play.durl[0]
    if (!file?.url || Number(file.size) > maxBytes) continue
    const url = new URL(file.url)
    if (url.protocol === 'http:') url.protocol = 'https:'
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !/\.bilivideo\.(com|cn)$/i.test(url.hostname)
    )
      throw new BiliError('B 站返回的播放地址无效。')
    const bytes = await read(url.href, {
      maxBytes,
      signal,
      allowLocal: false,
      allowLanFile: false,
      timeoutMs: 30_000,
      fetchImpl: (src, init) => request(src, { ...init, headers, redirect: 'error' }),
    })
    if (
      (file.size > 0 && bytes.length !== Number(file.size)) ||
      bytes.toString('ascii', 4, 8) !== 'ftyp'
    )
      throw new BiliError('B 站视频文件不完整或格式无效。')
    return bytes
  }
  throw new BiliError('没有符合大小限制的完整 MP4，无法读取画面。')
}

// Only the public subtitles of the exact part that was downloaded. Never borrow
// the operator's private browsing account from a group conversation.
export async function biliCues(id: string, cid: number, parent: AbortSignal, request = fetch): Promise<VideoCue[]> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(5000)])
  const query = new URLSearchParams({ cid: String(cid),
    ...(id.startsWith('BV') ? { bvid: id } : { aid: id.slice(2) }) })
  const res = await request('https://api.bilibili.com/x/player/v2?' + query, { headers, signal, redirect: 'error' })
  if (!res.ok) { await res.body?.cancel(); return [] }
  const payload = await res.json() as { data?: { subtitle?: { subtitles?: { lan: string; subtitle_url: string }[] } } }
  const tracks = payload?.data?.subtitle?.subtitles
  const track = tracks?.find(t => t.lan?.includes('zh')) || tracks?.[0]
  if (!track?.subtitle_url) return []
  const url = new URL(track.subtitle_url, 'https://www.bilibili.com')
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/^(?:[\w-]+\.)+(hdslb|bilibili)\.com$/i.test(url.hostname)) return []
  const response = await request(url.href, { signal, headers, redirect: 'error' })
  if (!response.ok || !response.body) { await response.body?.cancel(); return [] }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 2 * 1024 ** 2) return []
    chunks.push(Buffer.from(chunk))
  }
  const body = JSON.parse(Buffer.concat(chunks).toString()).body
  return Array.isArray(body) ? body.slice(0, 6000).map(c => ({ from: c?.from, to: c?.to, text: c?.content })) : []
}
