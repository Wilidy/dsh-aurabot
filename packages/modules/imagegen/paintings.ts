import { readdirSync, statSync, unlinkSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, extname, isAbsolute, join, normalize, relative } from 'node:path'
import { dataDir, ensureDir } from '../../../src/core/store/index.ts'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'

type SavePaintingOptions = Partial<Record<'now', any>>
type ListPaintingsOptions = Partial<Record<'limit', any>>
type OpenPaintFolderOptions = Partial<Record<'run' | 'platform', any>>

const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const dir = () => dataDir('imagegen')

export function savePainting(buf, prompt, { now = new Date() }: SavePaintingOptions = {}) {
  try {
    const d = dir()
    mkdirSync(d, { recursive: true })
    const p = (n) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
    const slug = String(prompt || '图')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .slice(0, 20)
    const ext =
      { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mimeOf(buf)] || 'png'
    for (let attempt = 0; ; attempt++) {
      const suffix = attempt ? '~' + randomUUID() : ''
      const file = join(d, `${stamp}${suffix}-${slug}.${ext}`)
      try {
        writeFileSync(file, buf, { flag: 'wx' })
        return file
      } catch (error) {
        if (error.code !== 'EEXIST' || attempt >= 3) throw error
      }
    }
  } catch (error) {
    return ''
  }
}

export function safeName(file) {
  const name = String(file || '').trim()
  if (!name || name !== basename(name)) return ''
  if (isAbsolute(name) || name.includes('\0')) return ''
  const full = normalize(join(dir(), name))
  if (relative(dir(), full).startsWith('..')) return ''
  return IMG_EXT.has(extname(name).toLowerCase()) ? name : ''
}

export function metaOf(file) {
  const base = String(file || '').replace(/\.[^.]+$/, '')
  const m = /^(\d{8})-(\d{6})(?:~[0-9a-f-]{36})?-(.*)$/.exec(base)
  if (!m) return { at: 0, prompt: base }
  const [, ymd, hms] = m
  const at = new Date(
    Number(ymd.slice(0, 4)),
    Number(ymd.slice(4, 6)) - 1,
    Number(ymd.slice(6, 8)),
    Number(hms.slice(0, 2)),
    Number(hms.slice(2, 4)),
    Number(hms.slice(4, 6)),
  ).getTime()
  return { at: Number.isFinite(at) ? at : 0, prompt: m[3] || '' }
}

export function listPaintings({ limit = 20 }: ListPaintingsOptions = {}) {
  const raw = Number(limit)
  const base = Number.isFinite(raw) ? raw : 20
  const n = Math.min(50, Math.max(1, Math.round(base)))
  let names = []
  try {
    names = readdirSync(dir()).filter((f) => IMG_EXT.has(extname(f).toLowerCase()))
  } catch (error) {
    return { items: [], total: 0, limit: n }
  }
  const all = []
  for (const file of names) {
    try {
      const st = statSync(join(dir(), file))
      const m = metaOf(file)
      all.push({ file, bytes: st.size, at: m.at || st.mtimeMs, prompt: m.prompt })
    } catch (error) {}
  }
  all.sort((a, b) => b.at - a.at)
  return { items: all.slice(0, n), total: all.length, limit: n }
}

export function paintingPath(file) {
  const name = safeName(file)
  if (!name) return ''
  const full = join(dir(), name)
  return existsSync(full) ? full : ''
}

const recent = new Map()
const KEEP = 10

export function rememberPainting(chatId, file) {
  const key = String(chatId || '')
  const name = basename(String(file || ''))
  if (!key || !safeName(name)) return 0
  const list = (recent.get(key) || []).filter((f) => f !== name)
  list.push(name)
  recent.set(key, list.slice(-KEEP))
  return 1
}

export function paintingCount(chatId) {
  return (recent.get(String(chatId || '')) || []).length
}

export function recentPaintings(chatId, limit = 10) {
  const list = recent.get(String(chatId || '')) || []
  const n = Math.max(1, Math.min(KEEP, Number(limit) || 10))
  const out = []
  for (let i = 0; i < Math.min(list.length, n); i++) {
    const file = list[list.length - 1 - i]
    const meta = metaOf(file)
    out.push({ index: i + 1, file, prompt: meta.prompt, at: meta.at })
  }
  return out
}

export function resolvePainting(chatId, ref) {
  const s = String(ref == null ? '' : ref).trim()
  if (!s) return null
  const list = recent.get(String(chatId || '')) || []
  let name = ''
  const alias = /^(latest|last|newest|最新|最近|上一张|刚才那张|刚画的|画作)$/i.test(s)
  const num = /^#?(\d{1,2})$/.exec(s)
  if (alias) {
    name = list.at(-1) || ''
    if (!name) {
      const latest = listPaintings({ limit: 1 }).items[0]
      name = latest ? latest.file : ''
    }
  } else if (num) {
    const i = Number(num[1])
    if (i >= 1 && i <= list.length) name = list[list.length - i]
  } else {
    name = safeName(s)
  }
  if (!name) return null
  const full = paintingPath(name)
  if (!full) return null
  const meta = metaOf(name)
  return { file: name, path: full, prompt: meta.prompt, at: meta.at }
}

export function removePainting(file) {
  const name = safeName(file)
  if (!name) return { ok: false, message: '文件名不对' }
  const full = join(dir(), name)
  if (!existsSync(full)) return { ok: false, message: '这张已经不在了' }
  try {
    unlinkSync(full)
    return { ok: true, message: '删掉了', file: name }
  } catch (error) {
    return { ok: false, message: '删不掉：' + error.message }
  }
}

export function openPaintFolder({
  run = spawn,
  platform = process.platform,
}: OpenPaintFolderOptions = {}) {
  const d = dir()
  ensureDir(d)
  try {
    const opts = { detached: true, stdio: 'ignore' }
    if (platform === 'win32') run('explorer.exe', [d], opts).unref()
    else if (platform === 'darwin') run('open', [d], opts).unref()
    else run('xdg-open', [d], opts).unref()
    return { ok: true, message: '打开了：' + d, path: d }
  } catch (error) {
    return { ok: false, message: '打不开文件夹：' + error.message, path: d }
  }
}

export const paintDir = dir
