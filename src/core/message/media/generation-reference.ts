import { imageSize, mimeOf } from './inspect.ts'
import { findFfmpeg, findSharp, shrinkImage } from './resize.ts'

export async function generationReference(
  source: Buffer,
  ffmpegPath = '',
  index = 1,
): Promise<Buffer> {
  if (mimeOf(source) !== 'image/gif') return source
  const { width, height } = imageSize(source)
  const fail = () =>
    Error('第 ' + index + ' 张 GIF 参考图无法读取首帧，请改用静态图片或检查 Sharp / FFmpeg')
  if (
    !/^GIF8[79]a$/.test(source.toString('ascii', 0, 6)) ||
    !width ||
    !height ||
    width * height > 16_777_216
  )
    throw fail()
  const sharp = await findSharp()
  if (typeof sharp === 'function') {
    try {
      return await sharp(source, { page: 0, pages: 1, limitInputPixels: 16_777_216 })
        .png()
        .toBuffer()
    } catch {
    }
  }
  const bytes = await shrinkImage(source, Math.max(width, height), findFfmpeg(ffmpegPath), {
    png: true,
    timeoutMs: 12000,
  })
  if (!bytes || mimeOf(bytes) !== 'image/png') throw fail()
  return bytes
}
