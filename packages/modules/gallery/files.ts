import { existsSync, readdirSync, rmSync } from 'node:fs'
import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'

export const DEFAULT_CATEGORY = '默认'
const RESERVED_WIN_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

export function sanitizeCategory(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 48)
  if (!cleaned || cleaned === '.' || cleaned === '..' || RESERVED_WIN_NAME.test(cleaned)) {
    return DEFAULT_CATEGORY
  }
  return cleaned
}

export function cleanTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、\r\n]+/) : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of list) {
    const tag = String(entry ?? '')
      .trim()
      .slice(0, 32)
    if (!tag || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    out.push(tag)
    if (out.length >= 24) break
  }
  return out
}

export function safeExt(mime: string, fallbackName = ''): string {
  if (EXT_BY_MIME[mime]) return EXT_BY_MIME[mime]
  const ext = extname(fallbackName).toLowerCase().replace(/^\./, '')
  if (ext === 'jpeg') return 'jpg'
  if (['png', 'jpg', 'gif', 'webp', 'bmp'].includes(ext)) return ext
  return 'png'
}

export function safeFilename(input: unknown) {
  const name = basename(String(input ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, '-')
    .trim().replace(/^[.\s]+|[.\s]+$/g, '')
  if (!name || RESERVED_WIN_NAME.test(name.split('.')[0].trim())) throw Error('文件名无效')
  const ext = extname(name)
  if (ext.length > 16 || Buffer.byteLength(name) > 220) throw Error('请缩短文件名')
  return name
}

export function insideRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return Boolean(rel && !rel.startsWith('..') && !isAbsolute(rel))
}

export function toPosixRelative(root: string, abs: string): string {
  return relative(resolve(root), resolve(abs)).split('\\').join('/')
}

export function removeDirIfEmpty(dirPath: string, root: string) {
  if (!insideRoot(root, dirPath)) return
  try {
    if (existsSync(dirPath) && readdirSync(dirPath).length === 0) {
      rmSync(dirPath, { recursive: false, force: true })
    }
  } catch {}
}

export function imageMime(buf: Buffer, filename = ''): string {
  const detected = mimeOf(buf)
  if (detected.startsWith('image/')) return detected
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  const ext = extname(filename).toLowerCase()
  if (ext === '.bmp' && buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  return ''
}
