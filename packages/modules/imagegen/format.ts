import { pickShape } from './shape.ts'

export function drawFormat(format) {
  if (format == null || format === '' || format === 'static') return 'static'
  if (format === 'gif') return 'gif'
  throw gifError('图片格式只支持 static（静态）或 gif（动图）')
}
export const gifError = (message) => Object.assign(new Error(message), { gifRequestError: true })
export function gifSizeFor(shape, config) {
  return (
    { square: '512x512', portrait: '384x576', landscape: '576x384', wide: '768x432' }[
      pickShape(shape, config)
    ] || '512x512'
  )
}
export const GIF_FIELDS = { output_format: 'gif', frame_count: 8, frame_duration_ms: 200 }

export { gifFrameCount } from '../../../src/core/message/media/inspect.ts'
