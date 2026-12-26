import { mkdtemp, rm } from 'node:fs/promises'
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { tmpdir } from 'node:os'
import { backup, DatabaseSync } from 'node:sqlite'
import { join, relative } from 'node:path'
import { storageRoot, organized, layoutPath } from '../../../src/core/store/layout.ts'
import { dataDir } from '../../../src/core/store/index.ts'

export interface Boundary {
  root: string
  id: string
}

interface CheckedPath {
  path: string
  info: BigIntStats | null
  key: string | null
  parentKey?: string
}

export interface FileRef {
  rel: string
  key: string | null
}

interface CheckedFile extends CheckedPath {
  info: BigIntStats
  key: string
}

export interface WalkedFile extends FileRef {
  id: string
}

export function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: string }).code
    : undefined
}

export const MANIFEST = 'aurabot-backup.json'
export const SCHEMA = 1
export const MAX_ZIP = 0xfffffff0
export const MAX_FILE = 2 ** 31 - 1
export const DEFLATE_MAX = 64 * 1024 * 1024
export const MAX_EXPANDED = 8 * 1024 ** 3
export const MAX_DIRECTORY = 32 * 1024 ** 2
export const MAX_MANIFEST = 8 * 1024 ** 2
export const STORE_EXT =
  /\.(png|jpe?g|gif|webp|mp3|mp4|m4a|ogg|opus|webm|zip|7z|rar|pth|index|onnx|safetensors)$/i

const SKIP = [
  '.backup',
  'backups',
  '.restore',
  '.restore-sessions',
  '.restore-pending.json',
  '.restore-modules.json',
  'logs',
  'tmp',
  'voice-cache',
  'archive-cache',
]

export const CONFIG_ONLY_SKIP = [
  'imagegen',
  'stickers',
  'video-out',
  'bili-shots',
  'module-homes/chat/models/debouncer-small',
]

export const memoryPrefix = (rel: string): string => rel.match(/^persona-data\/[^/]+\//)?.[0] || ''
export const memoryRel = (rel: string): string => rel.slice(memoryPrefix(rel).length)
export const skipped = (rel: string): boolean =>
  /^(?:modules-data|data\/plugins)\/(?:@aurabot-plugin\/)?adapter-bilibili\/(?:instances\/[^/]+\/)?adapter\/adapter-bilibili(?:\/|$)/.test(
    rel,
  ) ||
  /^(?:modules-data|data\/plugins)\/(?:@aurabot-plugin\/)?bilibili\/accounts(?:\/|$)/.test(rel) ||
  SKIP.some((s) => rel === s || rel.startsWith(s + '/')) ||
  rel.split('/').some((part) => part === 'node_modules' || part === '.aurabot-cache') ||
  rel.endsWith('.tmp') ||
  memoryRel(rel) === 'memory.sqlite-shm' ||
  memoryRel(rel).startsWith('memory.sqlite.migrating')

const LIFE_UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
export const LEGACY_LIFE_TEMP = [
  new RegExp(
    `^modules-data/life-advance/state-v2\\.json(?:\\.before-restore\\.(?:seq-)?\\d+-${LIFE_UUID}\\.bak)?\\.tmp-${LIFE_UUID}$`,
    'u',
  ),
  new RegExp(`^life-advance\\.state-v2\\.stage\\.${LIFE_UUID}\\.[a-f0-9]{64}\\.[a-f0-9]{64}$`, 'u'),
  /^life-advance\.state-v2\.aborted$/u,
]

export const fileId = (st: BigIntStats): string => [st.dev, st.ino, st.birthtimeNs].join(':')

export const sameRenamedFile = (before: BigIntStats, after: BigIntStats): boolean =>
  before.dev === after.dev && before.ino === after.ino
export const unsafePath = (rel: string): Error => new Error('不安全或已变化的备份路径：' + rel)

export function dataBoundary(path: string): Boundary {
  const root = realpathSync.native(path)
  const info = lstatSync(root, { bigint: true })
  if (!info.isDirectory()) throw unsafePath(path)
  return { root, id: fileId(info) }
}

export function checkPath(
  base: Boundary,
  rel: string,
  { directory = false, create = false }: { directory?: boolean; create?: boolean } = {},
): CheckedPath {
  if (rel ? !safeName(rel) : !directory) throw unsafePath(rel)
  const root = lstatSync(base.root, { bigint: true })
  if (
    !root.isDirectory() ||
    fileId(root) !== base.id ||
    relative(base.root, realpathSync.native(base.root))
  ) {
    throw unsafePath(rel)
  }
  const mapped = base.root === storageRoot() && organized() ? layoutPath(rel) : rel
  const parts = mapped ? mapped.split('/') : []
  const target = join(base.root, ...parts)
  const ids = [base.id]
  let path = base.root
  let info = root
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    const isDir = directory || index < parts.length - 1
    info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!info && create && isDir) {
      try {
        mkdirSync(path)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      info = lstatSync(path, { bigint: true })
    }
    if (!info) return { path: target, info: null, key: null }
    if (isDir ? !info.isDirectory() : !info.isFile()) throw unsafePath(rel)
    ids.push(fileId(info))
  }
  if (relative(path, realpathSync.native(path))) throw unsafePath(rel)
  return { path, info, key: ids.join('/'), parentKey: ids.slice(0, -1).join('/') }
}

export const sqliteMain = 'database.sqlite'
export const sidecars = ['-wal', '-shm', '-journal'].map(suffix => sqliteMain + suffix)

export function checkDatabase(path: string, snapshot = false) {
  const db = new DatabaseSync(path, { readOnly: !snapshot })
  try {
    db.exec('PRAGMA trusted_schema = OFF')
    if (snapshot) db.exec('PRAGMA journal_mode = DELETE')
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok')
      throw Error('备份中的 SQLite 数据库校验失败')
  } finally {
    db.close()
  }
}

export async function snapshotDatabase(base: Boundary, entry: WalkedFile) {
  const temp = await mkdtemp(join(tmpdir(), 'aurabot-sqlite-'))
  try {
    const path = join(temp, sqliteMain)
    for (const name of sidecars) checkPath(base, name)
    const original = verifyFile(base, entry)
    if (original.info.size > BigInt(MAX_FILE)) throw Error('SQLite 数据库过大，无法完整备份')
    const db = new DatabaseSync(original.path, { readOnly: true })
    try {
      await backup(db, path)
    } finally {
      db.close()
    }
    verifyFile(base, entry)
    checkDatabase(path, true)
    if (statSync(path).size > MAX_FILE) throw Error('SQLite 数据库过大，无法完整备份')
    return { data: readFileSync(path), mtime: original.info.mtime }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export const backupsDir = () => dataDir('backups')
export const stageDir = () => dataDir('.restore')
export const sessionStage = () => dataDir('.restore-sessions')
export const pendingFile = () => dataDir('.restore-pending.json')
export const modulesFile = () => dataDir('.restore-modules.json')
export const SOURCE_FILE = '.aurabot-source.json'

export function sessionDirName(cwd: string): string {
  const body = [...String(cwd).replace(/[\\/]+$/, '')]
    .map((ch) => {
      if (/[\\/:]/.test(ch)) return '-'
      return /[A-Za-z0-9._-]/.test(ch)
        ? ch
        : '~' + (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')
    })
    .join('')
    .replace(/-{2,}/g, '-')
  return `--${body}--`
}

export function safeName(name: string): boolean {
  if (
    !name ||
    name.includes('\\') ||
    name.includes('\0') ||
    name.startsWith('/') ||
    /^[a-zA-Z]:/.test(name)
  )
    return false
  return name
    .split('/')
    .every(
      (seg) =>
        seg &&
        seg !== '.' &&
        seg !== '..' &&
        (process.platform !== 'win32' ||
          (!/[<>:"|?*\x00-\x1f]|[ .]$/u.test(seg) &&
            !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(seg))),
    )
}

export function verifyFile(data: Boundary, entry: FileRef): CheckedFile {
  const named = checkPath(data, entry.rel)
  if (!named.info || !named.key || named.key !== entry.key) throw unsafePath(entry.rel)
  return { ...named, info: named.info, key: named.key }
}

export function removeChecked(data: Boundary | undefined, rel: string, directory = false): void {
  if (!data) return
  try {
    rmSync(checkPath(data, rel, { directory }).path, { force: true, recursive: directory })
  } catch {}
}

export let restoreInProgress = false

export async function withRestoreStage<T>(run: () => Promise<T>): Promise<T> {
  if (restoreInProgress) throw new Error('另一个备份正在暂存')
  restoreInProgress = true
  try {
    return await run()
  } finally {
    restoreInProgress = false
  }
}
