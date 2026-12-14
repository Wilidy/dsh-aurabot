import { createHash } from 'node:crypto'
import { constants, existsSync, mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from '../index.ts'
import { entries, isV1Work, regular } from './v1-files.ts'
import { lookMime } from '../../../persona/persona-look.ts'
import { readPersonaSupplement, savePersonaSupplement } from '../../../persona/personas.ts'

const read = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .trim()
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

export function cardLook(dir: string, id: string) {
  const meta = join(dir, id + '.look.json')
  const old = join(dir, id + '.look.img')
  const data = regular(meta) ? JSON.parse(read(meta)) : {}
  const appearance = typeof data.appearance === 'string' ? data.appearance.slice(0, 2000) : ''
  const images = []
  const list = Array.isArray(data.images)
    ? data.images
    : regular(old)
      ? [{ id: 'legacy', legacy: true }]
      : []
  for (const row of list.slice(0, 8)) {
    const legacy = row?.id === 'legacy' && row.legacy === true
    if (!legacy && (!/^[a-f0-9]{32}$/.test(row?.id) || !/^[a-f0-9]{64}$/.test(row?.hash))) continue
    const file = legacy ? 'look.img' : 'look.' + row.id + '.' + row.hash + '.img'
    const path = join(dir, id + '.' + file)
    if (!regular(path)) continue
    if (lstatSync(path).size > 5 * 1024 * 1024) throw Error('V1 参考图过大')
    const buf = readFileSync(path)
    lookMime(buf)
    const hash = digest(buf)
    if (row.hash && row.hash !== hash) throw Error('V1 参考图校验失败')
    images.push({
      file,
      info: {
        id: row.id,
        hash,
        reference: row.reference !== false,
        note: typeof row.note === 'string' ? row.note.slice(0, 120) : '',
        ...(legacy ? { legacy: true } : {}),
      },
    })
  }
  if (!images.length && !appearance) return
  return {
    dir,
    id,
    images,
    meta: {
      appearance,
      appearanceAt: Number(data.appearanceAt) || 0,
      source: data.source === 'vision' ? 'vision' : 'manual',
      stale: data.stale === true,
      images: images.map((x) => x.info),
    },
  }
}

export function installLook(folder: string, look: ReturnType<typeof cardLook>) {
  if (!look) return true
  const meta = join(folder, 'look.json')
  if (regular(meta)) {
    const current = JSON.parse(read(meta))
    if (
      current.appearance !== look.meta.appearance ||
      JSON.stringify(current.images) !== JSON.stringify(look.meta.images)
    )
      return false
  }
  for (const { file, info } of look.images) {
    const dest = join(folder, file)
    if (regular(dest) && digest(readFileSync(dest)) !== info.hash) return false
  }
  for (const { file, info } of look.images) {
    const dest = join(folder, file)
    if (existsSync(dest)) continue
    const from = join(look.dir, look.id + '.' + file)
    if (!regular(from)) throw Error('V1 参考图已变化')
    const buf = readFileSync(from)
    if (digest(buf) !== info.hash) throw Error('V1 参考图已变化')
    writeFileSync(dest, buf, { flag: 'wx' })
  }
  if (!existsSync(meta)) writeFileSync(meta, JSON.stringify(look.meta), { flag: 'wx' })
  return true
}

export function supplements(root: string, dir: string, cfg, current: boolean, state) {
  const chunks: string[] = []
  function add(label: string, raw: unknown) {
    if (typeof raw === 'string' && raw.trim()) chunks.push('### ' + label + '\n' + raw.trim())
  }
  const modules = join(root, 'modules-data')
  const global = join(modules, 'autotelic')
  const own = dir === root ? global : join(dir, 'autotelic')
  const available = regular(modules, true) && regular(global, true)
  const constraints = join(own, 'constraints.txt')
  if ((dir === root ? available : regular(own, true)) && regular(constraints))
    add('主人约束', read(constraints))
  else if (current) add('主人约束', cfg.ext?.autotelic?.constraintRules)
  if (Array.isArray(state.insights?.self))
    for (const item of state.insights.self) add('自身经验', item?.text)

  const skills = join(global, 'skills')
  if (current && available && regular(skills, true)) {
    for (const layer of ['memory', 'skills', 'instinct']) {
      for (const item of entries(join(skills, layer)).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!item.isFile() || !item.name.endsWith('.md')) continue
        const raw = read(join(skills, layer, item.name)).replace(
          /^---\r?\n[\s\S]*?\r?\n---\r?\n?/,
          '',
        )
        add((layer === 'memory' ? '经验' : '技能') + ' · ' + item.name.slice(0, -3), raw)
      }
    }
  }
  return chunks.join('\n\n')
}

export function installSupplement(id: string, content: string) {
  const folder = dataDir('personas', id)
  if (!regular(folder, true)) throw Error('未找到人格卡，无法保存补全')
  regular(join(folder, 'supplement.md'))
  const old = readPersonaSupplement(id)
  if (old.includes(content)) return { added: false, overflow: false }
  const prefix = [old, '## V1 迁移补充\n'].filter(Boolean).join('\n\n')
  const overflow = prefix.length + content.length > 12000
  if (overflow) {

    const name = 'supplement-v1-' + digest(Buffer.from(content)).slice(0, 16) + '.txt'
    const path = join(folder, name)
    if (!regular(path)) writeFileSync(path, content, { flag: 'wx' })
    if (old.includes(name)) return { added: false, overflow }
    const note = '\n\n完整的 V1 补充保存在同目录的 ' + name
    const room = 12000 - prefix.length - note.length
    if (room <= 0) return { added: false, overflow }
    savePersonaSupplement(
      id,
      prefix + content.slice(0, room).replace(/[\uD800-\uDBFF]$/, '') + note,
    )
  } else savePersonaSupplement(id, prefix + content)
  return { added: true, overflow }
}

export function creations(root: string) {
  const scan = (key: string) =>
    entries(join(root, key))
      .filter((f) => f.isFile() && isV1Work(key, f.name))
      .map((f) => f.name)
  return {
    imagegen: scan('imagegen'),
    'video-out': scan('video-out'),
  }
}
export async function copyWorks(root: string, dir: string, names: string[]) {
  if (!names.length) return 0
  const target = dataDir(dir)
  if (!regular(target, true)) mkdirSync(target, { recursive: true })
  let added = 0
  for (const name of names) {
    const file = join(root, dir, name)
    if (!regular(file)) throw Error('作品已变化')
    try {
      await copyFile(file, join(target, name), constants.COPYFILE_EXCL)
      added++
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  return added
}
