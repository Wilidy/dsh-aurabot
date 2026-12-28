import type { Element } from '../../../types/core/element.ts'
import { fetchImage } from '../../net/index.ts'

export interface StickerSource {
  selfId: string
  active(): boolean
  read?(el: Element, maxBytes: number, options?: { cache?: boolean }): Promise<Buffer>
  add?(path: string): Promise<string>
  rename?(id: string, name: string): Promise<void>
  remove?(id: string): Promise<void>
  list?(limit: number): Promise<Array<string | { url: string; emojiId: string }>>
  attributes?(item: Record<string, unknown>): Record<string, unknown>
}

export interface FaceTable {
  idOf(name: string): string | number | undefined
  nameOf(id: string | number): string | undefined
}

export function faceService(platform: string, botId: string) {
  return 'face-table/' + JSON.stringify([platform, botId])
}

export function stickerService(platform: string, botId: string) {
  return 'sticker-source/' + JSON.stringify([platform, botId])
}

export function readSticker(
  el: Element,
  maxBytes: number,
  source?: StickerSource,
  options?: { cache?: boolean },
) {
  if (source?.read) return source.read(el, maxBytes, options)
  const url = String(el.attrs.url || el.attrs.src || '').replace(
    /^data:image\/[\w.+-]+;base64,/i,
    'base64://',
  )
  return fetchImage(url, { maxBytes, allowLocal: false, allowLanFile: false, timeoutMs: 5000 })
}
