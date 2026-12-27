import { gifFrameCount, imageSize, mimeOf } from './inspect.ts'
import { findFfmpeg, findSharp, shrinkImage, shrinkWithSharp, type Crop } from './resize.ts'

type ImagePolicy = {
  slices: number
  side: number
  ffmpegPath: string
  grid?: (data: Buffer) => Promise<{
    buffer: Buffer
    selectedIndices: number[]
    totalFrames: number
    rows: number
    cols: number
  }>
  run: <T>(job: () => Promise<T>) => Promise<T>
}
type PreviewOptions = {
  slots: number
  maxBytes: number
  maxPixels: number
  budgetPixels?: number
  budgetBytes?: number
  maxSide: number
  ffmpegPath?: string
  forceJpeg?: boolean
  maxInputPixels?: number
  log?: { debug?: (...args: any[]) => void }
}
export type Preview = { bytes: Buffer; note?: string }

const policies = new WeakMap<object, () => ImagePolicy>()

export const convertsGif = (host: object) => Boolean(policies.get(host)?.().grid)

export function registerImagePolicy(host: object, read: () => ImagePolicy) {
  policies.set(host, read)
  return () => {
    if (policies.get(host) === read) policies.delete(host)
  }
}

export function previewLimits(attachments) {
  const limits = attachments?.imageLimits
  const normal = attachments?.normalizationPolicy
  return {
    maxBytes: Math.min(
      8 * 1024 ** 2,
      limits?.maxImageBytes || Infinity,
      normal?.maxBytes || Infinity,
    ),
    maxPixels: Math.min(
      2048 ** 2,
      limits?.maxImagePixels || Infinity,
      normal?.maxPixels || Infinity,
    ),
    maxSide: Math.min(
      2048,
      limits?.maxImageDimension || Infinity,
      normal?.maxDimension || Infinity,
    ),
    totalBytes: Math.min(32 * 1024 ** 2, limits?.maxMessageImageBytes || Infinity),
    totalPixels: 16 * 1024 ** 2,
    count: Math.min(16, limits?.maxImagesPerMessage || 16),
  }
}

export function regions(width: number, height: number, side: number, slots: number): Crop[] {
  const long = Math.max(width, height)
  const vertical = height > width
  if (!width || !height || long <= side || long < Math.min(width, height) * 3 || slots < 2)
    return []
  const overlap = Math.min(96, Math.floor(side / 16))
  const count = Math.min(slots, Math.ceil((long - overlap) / (side - overlap)))
  const length = Math.ceil((long + overlap * (count - 1)) / count)
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(((long - length) * i) / (count - 1))
    return vertical
      ? { left: 0, top: start, width, height: length }
      : { left: start, top: 0, width: length, height }
  })
}

export async function modelPreviews(
  host: object,
  source: Buffer,
  options: PreviewOptions,
): Promise<Preview[]> {
  const policy = policies.get(host)?.()
  const processImage = async (): Promise<Preview[]> => {
    const { maxBytes, maxPixels, slots, log } = options
    if (slots < 1 || maxBytes < 1 || maxPixels < 1) return []
    const side = Math.min(options.maxSide, policy?.side || 2048)
    const original = imageSize(source)
    const mime = mimeOf(source)
    if (!mime.startsWith('image/')) throw Error('无法识别图片格式')
    if (
      original.width * original.height > (options.maxInputPixels || 128_000_000) ||
      Math.max(original.width, original.height) > 131072
    )
      throw Error('图片超过安全解码范围')
    const gif = mime === 'image/gif'
    let input = source
    let note = ''
    const originalGif = gif && !policy?.grid && !options.forceJpeg
    if (gif && !originalGif && gifFrameCount(source) > 1) {
      note = '动图仅提供首帧，不能据此推断动作。'
      if (policy?.grid) {
        try {
          const grid = await policy.grid(source)
          input = grid.buffer
          note = `动图已按画面变化抽取 ${grid.selectedIndices.length}/${grid.totalFrames} 个关键帧，拼成 ${grid.cols}×${grid.rows} 静态网格图，请按从左到右、从上到下的时间顺序阅读。`
        } catch (error) {
          log?.debug?.('GIF 抽帧失败，尝试首帧', error.message)
        }
      }
    }
    const { width, height } = imageSize(input)
    const cuts = gif ? [] : regions(width, height, side, Math.min(slots, policy?.slices || 1))
    const parts = cuts.length || 1
    const pixels = Math.min(maxPixels, Math.floor((options.budgetPixels ?? maxPixels) / parts))
    const bytes = Math.min(maxBytes, Math.floor((options.budgetBytes ?? maxBytes) / parts))
    if (bytes < 1 || pixels < 1) throw Error('当前图片没有可用预算')
    const fits = (data: Buffer) => {
      const size = imageSize(data)
      if ((options.forceJpeg || policy) && (!size.width || !size.height)) return false
      return (
        data.length <= bytes &&
        Math.max(size.width, size.height) <= side &&
        size.width * size.height <= pixels
      )
    }
    if (originalGif) {
      if (!fits(source)) throw Error('原始 GIF 超出图片预算')
      return [{ bytes: source }]
    }
    if (!cuts.length && !options.forceJpeg && mimeOf(input) !== 'image/gif' && fits(input))
      return [{ bytes: input, note }]
    const sharp = await findSharp()
    const ffmpeg = findFfmpeg(options.ffmpegPath || policy?.ffmpegPath || '')
    const previews: Preview[] = []
    for (let i = 0; i < parts; i++) {
      const crop = cuts[i]
      const w = crop?.width || width
      const h = crop?.height || height
      const edge = Math.max(w, h)
      let target = Math.min(side, Math.floor(edge * Math.sqrt(pixels / Math.max(1, w * h))) || side)
      let result: Buffer | null = null
      for (let attempt = 0; attempt < 5 && target > 0; attempt++) {
        const data =
          (await shrinkWithSharp(sharp, input, target, crop)) ||
          (ffmpeg && (await shrinkImage(input, target, ffmpeg, { crop })))
        if (!data) break
        const size = imageSize(data)
        if (size.width && size.height && fits(data)) {
          result = data
          break
        }
        target = Math.floor(target * 0.72)
      }
      if (!result) throw Error('无法在预算内生成图片预览')
      previews.push({
        bytes: result,
        note: crop
          ? `同一张长图，${height > width ? '从上到下' : '从左到右'}第 ${i + 1}/${parts} 段，相邻片段有重叠。`
          : note,
      })
    }
    return previews
  }
  return policy ? policy.run(processImage) : processImage()
}
