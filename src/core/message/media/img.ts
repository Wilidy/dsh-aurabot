import { mimeOf } from './inspect.ts'
import { modelPreviews, previewLimits } from './preview.ts'
export { findFfmpeg, findSharp, shrinkImage, shrinkWithSharp } from './resize.ts'

type ImageToolBlockOptions = {
  name?: string
  ffmpegPath?: string
  maxSide?: number
  maxBytes?: number
  maxInputPixels?: number
  forceJpeg?: boolean
  log?: { debug?: (...args: any[]) => void }
}

export async function imageToolBlock(dsh, buf: Buffer, options: ImageToolBlockOptions = {}) {
  const att = dsh?.attachments || dsh?.get?.('attachments')
  if (!att?.admitPromptContent) return null
  const limits = previewLimits(att)
  try {
    const [preview] = await modelPreviews(dsh, buf, {
      ...options,
      slots: 1,
      maxSide: Math.min(limits.maxSide, options.maxSide || 1024),
      maxBytes: Math.min(limits.totalBytes, limits.maxBytes, options.maxBytes || 500 * 1024),
      maxPixels: limits.maxPixels,
    })
    if (!preview) return null
    const [block] = await att.admitPromptContent([
      { type: 'image', data: preview.bytes.toString('base64'), mediaType: mimeOf(preview.bytes),
        ...(options.name ? { name: options.name } : {}) },
    ])
    if (block?.type === 'image' && block.attachment) {
      const registered = { ...block }
      delete registered.data
      return registered
    }
  } catch (error) {
    options.log?.debug?.('工具图片预览不可用：', error.message)
  }
  return null
}
