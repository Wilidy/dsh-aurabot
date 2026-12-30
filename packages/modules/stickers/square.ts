import { imageSize, mimeOf } from '../../../src/core/message/media/inspect.ts'
import { findFfmpeg, findSharp, shrinkImage } from '../../../src/core/message/media/resize.ts'

// The library ID, original file and recognition all use the unmodified bytes.
// Never flatten a sequence into a still image, even if its decoder supports only frame one.
export async function squareSticker(bytes: Buffer, ffmpegPath: string, signal?: AbortSignal) {
  const type = mimeOf(bytes)
  if (signal?.aborted || !['image/png', 'image/webp', 'image/jpeg'].includes(type)) return
  if (type === 'image/png' && bytes.includes('acTL')) return
  if (type === 'image/webp' && bytes.toString('ascii', 12, 16) === 'VP8X' && (bytes[20] & 2)) return
  const { width, height } = imageSize(bytes)
  const limitInputPixels = 32 * 1024 * 1024
  if (!width || !height || width * height > limitInputPixels) return
  const side = Math.min(2048, Math.max(width, height))
  const sharp = await findSharp()
  if (typeof sharp === 'function') {
    try {
      return await sharp(bytes, { limitInputPixels })
        .rotate()
        .resize({ width: side, height: side, fit: 'contain', background: '#fff' })
        .flatten({ background: '#fff' })
        .png()
        .toBuffer() as Buffer
    } catch {
      // An installed Sharp build may not include this codec. Try the local FFmpeg.
    }
  }
  const result = await shrinkImage(bytes, side, findFfmpeg(ffmpegPath), {
    square: true, signal, timeoutMs: 12000,
  })
  if (!result || mimeOf(result) !== 'image/png') return
  const size = imageSize(result)
  if (size.width === side && size.height === side) return result
}
