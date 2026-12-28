import { lstatSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { regular } from './v1-files.ts'

const maxBytes = 20 * 1024 * 1024

export function legacyStickers(root: string) {
  const dir = join(root, 'stickers')
  const index = join(dir, 'index.json')
  if (!regular(dir, true) || !regular(index)) return []
  const { items } = JSON.parse(readFileSync(index, 'utf8').replace(/^\uFEFF/, ''))
  if (!Array.isArray(items)) throw Error('无法读取 V1 表情库索引')
  return items.map(item => {
    const file = String(item?.file ?? '')
    if (!file || /[\\/:\0]/.test(file) || file === '.' || file === '..') return null
    const path = join(dir, file)
    if (!regular(path)) return null
    const { size, mtimeMs } = lstatSync(path)
    return { file, size, mtimeMs, name: String(item.name || ''),
      tags: Array.isArray(item.tags) ? item.tags.filter(tag => typeof tag === 'string').slice(0, 5) : [] }
  })
}

export async function importStickers(root: string, items: ReturnType<typeof legacyStickers>, save) {
  let added = 0, failed = 0
  const dir = join(root, 'stickers')
  for (const item of items) {
    try {
      if (!item || !item.size || item.size > maxBytes || !regular(dir, true)) throw Error()
      const file = join(dir, item.file)
      if (!regular(file)) throw Error()
      const stat = lstatSync(file)
      if (stat.size !== item.size || stat.mtimeMs !== item.mtimeMs) throw Error()
      const result = await save(await readFile(file), item.name, item.tags)
      if (!result?.ok) failed++
      else if (!result.existed) added++
    } catch {
      failed++
    }
  }
  return { added, failed }
}
