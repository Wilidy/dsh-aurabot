import { randomUUID } from 'node:crypto'
import type { BotLike } from '../../../src/types/adapter/bot.ts'
import type { Element } from '../../../src/types/core/element.ts'
import type { FeedAttachment } from '../../../src/types/core/feed-message.ts'
import { elementBytes, fetchImage } from '../../../src/core/net/index.ts'
import { imageSize, mediaType } from '../../../src/core/message/media/inspect.ts'
import { findFfmpeg, findSharp, shrinkImage, shrinkWithSharp } from '../../../src/core/message/media/resize.ts'
import { buildWav } from '../../../src/core/message/media/wav.ts'
import { runCodec } from '../../adapters/qq/silk/index.ts'

type Kind = FeedAttachment['kind']
type Asset = { bytes: Buffer; mime: string }
type Source = { kind: Kind; url: string; file: string; fileId: string }
type Entry = {
  source: Source
  owner: Pick<BotLike, 'platform' | 'id' | 'selfId'>
  room: string
  type: 'group' | 'private' | 'channel'
  cost: number
}
export type ResolveBot = (id: string, platform: string) => BotLike | undefined

const MB = 1024 ** 2
const inlinePrefix = /^data:[^;,]*;base64,/i
const types = new Map<string, Kind>([
  ['image', 'image'], ['img', 'image'], ['sticker', 'image'], ['mface', 'image'],
  ['audio', 'audio'], ['voice', 'audio'], ['record', 'audio'], ['video', 'video'],
])
function sourceOf({ type, attrs }: Element): Source | undefined {
  let kind = types.get(type)
  if (type === 'file') {
    const mime = String(attrs.mime || attrs['mime-type'] || '').split('/')[0]
    const name = String(attrs.name || attrs.title || attrs.url || '').split('?')[0]
    if (mime === 'image' || mime === 'audio' || mime === 'video') kind = mime
    else if (/\.(png|jpe?g|gif|webp|avif)$/i.test(name)) kind = 'image'
    else if (/\.(mp3|wav|ogg|m4a|aac|flac|silk)$/i.test(name)) kind = 'audio'
    else if (/\.(mp4|webm|m4v|ogv|mov)$/i.test(name)) kind = 'video'
  }
  if (!kind) return
  const candidates = [attrs.url, attrs.src, attrs.file]
  const raw = candidates.find(v => typeof v === 'string' && /^(?:https?:\/\/|base64:\/\/|data:[^;,]*;base64,)/i.test(v))
  if (raw && raw.length > (/^https?:/i.test(raw) ? 8192 : 34 * MB)) return
  const url = raw?.replace(inlinePrefix, 'base64://') || ''
  const identifier = (v: unknown) => typeof v === 'string' && /^[\w+=.-]{1,512}$/.test(v) && !v.includes('..') ? v : ''
  const file = identifier(attrs.file) || identifier(attrs.url)
  const fileId = identifier(attrs.fileId || attrs.file_id || attrs.id)
  if (url || file || fileId) return { kind, url, file, fileId }
}

async function load(entry: Entry, resolve: ResolveBot, signal: AbortSignal): Promise<Asset> {
  const { owner, source, type, room } = entry
  const { kind, fileId, file } = source
  const candidate = resolve(owner.id, owner.platform)
  const bot = candidate?.selfId === owner.selfId ? candidate : undefined
  const options = {
    maxBytes: (kind === 'video' ? 50 : 16) * MB, timeoutMs: 15000, signal,
    allowLocal: false, allowGatewayLocal: false, allowLanFile: false, cache: false,
  }
  let url = source.url
  if (!url && fileId && bot && owner.platform !== 'qq') {
    const value = await bot.getFileUrl(room, { id: fileId, name: '' }, type === 'private' ? 'private' : 'group')
    url = value.replace(inlinePrefix, 'base64://')
  }
  let bytes: Buffer
  if (kind === 'image') {
    bytes = await elementBytes({ attrs: { url, file, fileId } }, owner.platform === 'qq' ? bot : null, options)
  } else {
    try {
      bytes = await fetchImage(url, options)
      if (kind === 'audio' && bytes.toString('ascii', 0, 5) === '#!AMR') throw Error('需要网关转换 AMR')
    } catch (error) {
      if (!bot || owner.platform !== 'qq' || !(file || fileId) || signal.aborted) throw error
      const item = kind === 'audio'
        ? await bot.internal('get_record', { file: file || fileId, out_format: 'wav' }, { timeoutMs: 15000 })
        : await bot.internal('get_file', { file_id: fileId || file }, { timeoutMs: 15000 })
      bytes = await fetchImage(item?.base64 ? 'base64://' + item.base64 : item?.url || item?.file, options)
    }
  }
  signal.throwIfAborted()
  if (kind === 'audio' && bytes.toString('latin1', 0, 16).includes('#!SILK_V3')) {
    if (bytes.length > 2 * MB) throw Error('语音过大')
    const { data } = await runCodec('decode', bytes, 24000, signal)
    bytes = buildWav(new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2), 24000)
  }
  const mime = mediaType(bytes, '', kind === 'audio' ? 'voice' : kind)
  if (!mime.startsWith(kind + '/')) throw Error('附件格式不符')
  if (kind === 'image') {
    const { width, height } = imageSize(bytes)
    if (width * height > 64_000_000) throw Error('图片像素过高')
  }
  return { bytes, mime }
}

export function createFeedMedia(ffmpegPath = () => '') {
  const entries = new Map<string, Entry>()
  const cache = new Map<string, Asset>()
  const pending = new Map<string, Promise<Asset | undefined>>()
  let sourceSize = 0, cachedSize = 0
  let controller = new AbortController()
  const queue: (() => void)[] = []
  let running = 0
  let sharp: ReturnType<typeof findSharp> | undefined
  function drop(key: string) {
    cachedSize -= cache.get(key)?.bytes.length || 0
    cache.delete(key)
  }
  function remove(id: string) {
    sourceSize -= entries.get(id)?.cost || 0
    entries.delete(id)
    drop(id)
    drop(id + ':thumb')
  }
  function add(node: Element, bot: Entry['owner'], room: string, type: Entry['type']): FeedAttachment | undefined {
    const source = sourceOf(node)
    if (!source) return
    const cost = source.url.length + source.file.length + source.fileId.length
    const id = randomUUID()
    const { platform, id: botId, selfId } = bot
    entries.set(id, { source, room, type, cost, owner: { platform, id: botId, selfId } })
    sourceSize += cost
    while (sourceSize > 48 * MB) remove(entries.keys().next().value!)
    return { kind: source.kind, id }
  }
  async function get(id: string, thumb: boolean, resolve: ResolveBot): Promise<Asset | undefined> {
    const entry = entries.get(id)
    if (!entry) return
    const small = thumb && entry.source.kind === 'image'
    const key = small ? id + ':thumb' : id
    const hit = cache.get(key)
    if (hit) {
      cache.delete(key)
      cache.set(key, hit)
      return hit
    }
    if (pending.has(key)) return pending.get(key)
    if (queue.length >= 32) return
    async function limited(job: () => Promise<Asset | undefined>) {
      if (running >= 3) await new Promise<void>(resume => queue.push(resume))
      else running++
      try {
        if (entries.has(id)) return await job()
      } finally {
        const next = queue.shift()
        if (next) next()
        else running--
      }
    }
    const read = async () => {
      if (!small) return limited(() =>
        load(entry, resolve, AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])))
      const original = await get(id, false, resolve)
      if (!original) return
      const size = imageSize(original.bytes)
      if (!size.width || !size.height || (Math.max(size.width, size.height) <= 480 && original.bytes.length < 256 * 1024))
        return original
      return limited(async () => {
        const bytes = await shrinkWithSharp(await (sharp ??= findSharp()), original.bytes, 480) ||
          await shrinkImage(original.bytes, 480, findFfmpeg(ffmpegPath()), { timeoutMs: 6000 })
        return bytes ? { bytes, mime: 'image/jpeg' } : original
      })
    }
    const job = read().then(asset => {
      if (!asset || !entries.has(id)) return
      if (!small || asset !== cache.get(id)) {
        cache.set(key, asset)
        cachedSize += asset.bytes.length
        while (cachedSize > 64 * MB) drop(cache.keys().next().value!)
      }
      return asset
    }).finally(() => pending.delete(key))
    pending.set(key, job)
    return job
  }
  function clear() {
    controller.abort()
    controller = new AbortController()
    entries.clear()
    cache.clear()
    sourceSize = cachedSize = 0
  }
  return { add, get, remove, clear }
}
