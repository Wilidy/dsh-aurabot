import { imageSize, mimeOf } from './inspect.ts'
import { mediaLimits } from './limits.ts'
import { modelPreviews, previewLimits } from './preview.ts'

export type ModelPart = {
  type: string
  text?: string
  name?: string
  data?: string | Buffer
  mediaType?: string
  attachment?: unknown
}

export type AdmissionOptions = {
  config?: { media?: { maxImages?: number }; local?: { ffmpegPath?: string } }
  log?: { warn?: (...args: any[]) => void; debug?: (...args: any[]) => void }
  signal?: AbortSignal
}

export async function admitModelImages(
  host,
  content: ModelPart[],
  { config, log, signal }: AdmissionOptions = {},
) {
  const requested = content.filter((c) => c.type === 'image').length
  if (!requested) return { blocks: content, origins: [] as number[] }
  const att = host.attachments || host.get?.('attachments')
  const text = (value: string): ModelPart => ({ type: 'text', text: value })
  const unavailable = () => ({
    origins: [] as number[],
    blocks: [
      ...content.filter((c) => c.type !== 'image'),
      text('本轮图片附件未送达，只收到文字记录。'),
    ],
  })
  if (!att?.admitPromptContent) return unavailable()
  const limits = previewLimits(att)
  let slots = Math.min(mediaLimits(config?.media).maxImages, limits.count)
  let pixels = limits.totalPixels
  let bytes = limits.totalBytes
  const prepared: ModelPart[] = []
  const indexes: number[] = []
  let missing = 0
  let source = 0
  for (const part of content) {
    if (part.type !== 'image') {
      prepared.push(part)
      continue
    }
    signal?.throwIfAborted()
    source++
    if (!slots) {
      missing++
      continue
    }
    if (part.attachment) {
      prepared.push(part)
      indexes.push(source - 1)
      slots--
      continue
    }
    try {
      const input = Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data || '', 'base64')
      const available = Math.max(1, slots - (requested - source))
      const previews = await modelPreviews(host, input, {
        ...limits,
        slots: available,
        budgetPixels: Math.floor((pixels * available) / slots),
        budgetBytes: Math.floor((bytes * available) / slots),
        ffmpegPath: config?.local?.ffmpegPath,
        log,
      })
      if (!previews.length) throw Error('没有剩余图片预算')
      for (const preview of previews) {
        if (preview.note) prepared.push(text(`[原图 ${source}] ${preview.note}`))
        const size = imageSize(preview.bytes)
        pixels -= size.width * size.height
        bytes -= preview.bytes.length
        slots--
        indexes.push(previews.length === 1 ? source - 1 : -1)
        prepared.push({
          ...part,
          data:
            preview.bytes === input && typeof part.data === 'string'
              ? part.data
              : preview.bytes.toString('base64'),
          mediaType: mimeOf(preview.bytes),
        })
      }
    } catch (error) {
      log?.warn?.(`第 ${source} 张图片预处理失败，跳过该图：`, error?.message ?? error)
      missing++
    }
  }

  const count = prepared.filter((c) => c.type === 'image').length
  if (!count) return unavailable()
  signal?.throwIfAborted()
  let accepted: ModelPart[]
  let origins = indexes
  try {
    accepted = await att.admitPromptContent(prepared)
  } catch (error) {
    log?.warn?.('图片批量登记失败：', error?.message ?? error)
    if (count === 1) return unavailable()
    accepted = []
    origins = []
    let index = -1
    for (const part of prepared) {
      signal?.throwIfAborted()
      if (part.type !== 'image') {
        accepted.push(part)
        continue
      }
      index++
      try {
        const [block] = await att.admitPromptContent([part])
        if (block?.type === 'image') {
          accepted.push(block)
          origins.push(indexes[index])
          continue
        }
      } catch (failure) {
        log?.warn?.('跳过无法登记的图片：', failure?.message ?? failure)
      }
      accepted.push(text('[此处图片未送达]'))
    }
  }
  const delivered = accepted.filter((c) => c.type === 'image').length
  if (!delivered) return unavailable()
  if (missing || delivered < count) {
    accepted = [
      ...accepted,
      text(`本轮实际附图 ${delivered} 张，其余附件未送达，只依据实际可见的图作答。`),
    ]
  }
  return { blocks: accepted, origins: origins.length === delivered ? origins : [] }
}
