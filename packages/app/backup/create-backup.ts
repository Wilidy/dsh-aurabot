import { randomUUID } from 'node:crypto'
import { open, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs'
import { crc32, deflateRawSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { storageRoot, organized } from '../../../src/core/store/layout.ts'
import { packageName } from '../../../src/core/config/canvas/tree.ts'
import { backupSettings } from '../../../src/core/config/state/files.ts'
import { dataDir, dshHome } from '../../../src/core/store/index.ts'
import { readLegacyMemory, MEMORY_FILES } from '../../../src/core/store/migrations/persona-memory.ts'
import type { Database } from 'minato'
import { dosTime, localHeader, centralHeader } from './zip-write.ts'
import {
  type Boundary,
  type WalkedFile,
  MANIFEST,
  SCHEMA,
  MAX_ZIP,
  MAX_FILE,
  DEFLATE_MAX,
  MAX_EXPANDED,
  MAX_DIRECTORY,
  MAX_MANIFEST,
  STORE_EXT,
  CONFIG_ONLY_SKIP,
  memoryPrefix,
  memoryRel,
  skipped,
  LEGACY_LIFE_TEMP,
  fileId,
  unsafePath,
  dataBoundary,
  checkPath,
  sqliteMain,
  sidecars,
  snapshotDatabase,
  SOURCE_FILE,
  sessionDirName,
  safeName,
} from './backup-files.ts'

export interface ZipEntry {
  name: string
  method: number
  time: number
  date: number
  crc: number
  packed: number
  size: number
  offset: number
}

export interface ZipReadEntry extends ZipEntry {
  flags: number
  start: number
}

export interface BackupManifest {
  schema: number
  app: string
  version?: string
  createdAt?: string
  configOnly?: boolean
  dataDir?: string
  home?: string
  workspaceDir?: string
  platform?: string
  market?: string[]
  sessions?: number
  files?: number
  bytes?: number
  skipped?: string[]
  excluded?: string[]
}

interface BackupQueueItem {
  name: string
  base?: Boundary
  entry?: WalkedFile
  captured?: Buffer
}

export interface CreateBackupOptions {
  database?: Database
  version?: string
  workspaceDir?: string
  now?: Date
  local?: boolean
  onProgress?: (progress: { done: number; total: number }) => void
  configOnly?: boolean
}

export interface BackupResult {
  file: string
  name: string
  files: number
  bytes: number
  skipped: string[]
  market: string[]
  sessions: number
  configOnly: boolean
}

export interface ParsedManifest extends BackupManifest {
  schema: number
  app: string
}

async function walk(
  base: Boundary,
  rel: string,
  out: WalkedFile[],
  skippedFiles: string[],
  market: string[] = [],
  extraSkip: string[] = [],
  parentKey?: string,
  prefixLength = 0,
): Promise<void> {
  const dir = checkPath(base, rel, { directory: true })
  if (!dir.info || (parentKey && dir.parentKey !== parentKey)) throw unsafePath(rel)
  const items = await readdir(dir.path, { withFileTypes: true })
  if (!rel && base.root === storageRoot() && organized()) {
    for (const name of [
      'modules',
      'modules-data',
      'module-homes',
      'sessions.json',
      'owned-sessions.jsonl',
      'chatlog',
      'audit',
    ]) {
      const path = dataDir(name)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (stat) items.push(Object.assign(stat, { name }) as unknown as (typeof items)[number])
    }
  }
  if (checkPath(base, rel, { directory: true }).key !== dir.key) throw unsafePath(rel)
  for (const item of items) {
    const path = rel ? rel + '/' + item.name : item.name
    const entryName = path.slice(prefixLength)
    if (
      skipped(entryName) ||
      extraSkip.some((s) => entryName === s || entryName.startsWith(s + '/')) ||
      item.isSymbolicLink()
    )
      continue
    try {
      if (item.isDirectory()) {
        if (/^modules\/[^/]+(?:\/[^/]+)?$/.test(entryName) && checkPath(base, path + '/' + SOURCE_FILE).info) {
          market.push(entryName.slice('modules/'.length).replace(/^@/, ''))
          continue
        }
        await walk(
          base,
          path,
          out,
          skippedFiles,
          market,
          extraSkip,
          !rel && base.root === storageRoot() && organized() ? undefined : dir.key,
          prefixLength,
        )
      } else if (item.isFile()) {
        const entry = checkPath(base, path)
        if (
          !entry.info ||
          (entry.parentKey !== dir.key && !(base.root === storageRoot() && organized() && !rel))
        )
          throw unsafePath(path)
        out.push({ rel: path, key: entry.key, id: fileId(entry.info) })
      }
    } catch {
      skippedFiles.push(entryName)
    }
  }
}

async function readBackupFile(
  base: Boundary,
  entry: WalkedFile,
): Promise<{ data: Buffer; mtime: Date }> {
  const verify = () => {
    const actual = checkPath(base, entry.rel)
    if (actual.key !== entry.key) throw unsafePath(entry.rel)
    return actual.path
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const file = await open(verify(), flags)
  try {
    const before = await file.stat({ bigint: true })
    if (!before.isFile() || fileId(before) !== entry.id) throw unsafePath(entry.rel)
    verify()
    if (before.size > BigInt(MAX_FILE)) throw new Error('备份文件过大')
    const data = Buffer.allocUnsafe(Number(before.size))
    let pos = 0
    while (pos < data.length) {
      const { bytesRead } = await file.read(data, pos, data.length - pos, pos)
      if (!bytesRead) throw unsafePath(entry.rel)
      pos += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    ) {
      throw unsafePath(entry.rel)
    }
    verify()
    return { data, mtime: before.mtime }
  } finally {
    await file.close()
  }
}

export async function createBackup({
  database,
  version = '',
  workspaceDir = '',
  now = new Date(),
  local = false,
  onProgress = () => {},
  configOnly = false,
}: CreateBackupOptions = {}): Promise<BackupResult> {
  const root = storageRoot()
  await mkdir(root, { recursive: true })
  const data = dataBoundary(root)
  checkPath(data, 'backups', { directory: true, create: true })
  const stamp = now.toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, local ? 18 : 13)
  const name = `aurabot-${configOnly ? 'config' : 'backup'}-${stamp}.zip`
  const finalRel = 'backups/' + name
  const tmpRel = finalRel + '.' + randomUUID() + '.tmp'
  const final = checkPath(data, finalRel).path
  const tmp = checkPath(data, tmpRel).path
  const market: string[] = []
  const snapshot = organized() ? backupSettings() : undefined
  const walked: WalkedFile[] = []
  const skippedFiles: string[] = []
  await walk(data, '', walked, skippedFiles, market, configOnly ? CONFIG_ONLY_SKIP : [])
  if (snapshot) {
    for (const row of snapshot.$pluginInstances) {
      const prefix = 'instances/' + row.uuid + '/data'
      if (!checkPath(data, prefix, { directory: true }).info) continue
      const entries: WalkedFile[] = []
      const pkg = packageName(row.id)
      const excluded = pkg === packageName('adapter-bilibili') ? ['adapter/adapter-bilibili'] :
        pkg === packageName('bilibili') ? ['accounts'] : []
      await walk(data, prefix, entries, skippedFiles, [], excluded.map(path => prefix + '/' + path))
      walked.push(...entries)
    }
  }

  const memoryRoots = ['', ...new Set(walked.map(({ rel }) => memoryPrefix(rel)).filter(Boolean))]
  for (const prefix of memoryRoots) for (const rel of MEMORY_FILES) checkPath(data, prefix + rel)
  const memoryFiles = new Map<string, Buffer>()
  if (database?.tables.bot_memory) {
    const rows = await database.get('bot_memory', {})
    if (rows.length) {
      memoryFiles.set(
        'bot-memory-restore.json',
        Buffer.from(JSON.stringify(rows.map(({ scope, state }) => ({ scope, state })))),
      )
    }
  }
  if (database?.tables.persona_memory) {
    for (const { scope, state } of await database.get('persona_memory', {})) {
      if ((scope && !safeName(scope)) || scope.includes('/')) throw Error('无效的人格标识')
      memoryFiles.set(
        (scope ? 'persona-data/' + scope + '/' : '') + 'memory-restore.json',
        Buffer.from(JSON.stringify(state)),
      )
    }
  }
  for (const prefix of memoryRoots) {
    const name = prefix + 'memory-restore.json'
    if (memoryFiles.has(name)) continue
    const state = await readLegacyMemory(prefix ? dataDir(prefix.slice(0, -1)) : dataDir())
    if (state) memoryFiles.set(name, Buffer.from(JSON.stringify(state)))
  }
  const files = walked.filter(
    ({ rel }) =>
      !memoryFiles.has(rel) && !sidecars.includes(rel) &&
      !MEMORY_FILES.includes(memoryRel(rel)) &&
      !LEGACY_LIFE_TEMP.some((pattern) => pattern.test(rel)),
  )
  const queue: BackupQueueItem[] = files.map((entry) => ({
    base: data,
    entry,
    name: 'data/' + entry.rel,
  }))
  if (snapshot) {
    queue.push({
      name: 'data/config.json',
      captured: Buffer.from(JSON.stringify(snapshot)),
    })
    for (const folder of ['mappings', 'logs']) {
      const origin = join(root, folder)
      if (relative(origin, realpathSync.native(origin))) throw unsafePath(folder)
      const boundary = dataBoundary(origin)
      if (!checkPath(boundary, 'personas', { directory: true }).info) continue
      const entries: WalkedFile[] = []
      await walk(boundary, 'personas', entries, skippedFiles)
      for (const entry of entries) {
        const match =
          folder === 'mappings'
            ? /^personas\/([^/]+)\/(sessions\.json)$/.exec(entry.rel)
            : /^personas\/([^/]+)\/chat\/(.+)$/.exec(entry.rel)
        if (match)
          queue.push({
            base: boundary,
            entry,
            name:
              'data/persona-data/' +
              match[1] +
              '/' +
              (folder === 'logs' ? 'chatlog/' : '') +
              match[2],
          })
      }
    }
  }
  for (const [rel, captured] of memoryFiles) queue.push({ name: 'data/' + rel, captured })
  const sessionFiles: WalkedFile[] = []
  if (workspaceDir && existsSync(dshHome())) {
    const home = dataBoundary(dshHome())
    const sessionRel = 'sessions/' + sessionDirName(workspaceDir)
    if (checkPath(home, sessionRel, { directory: true }).info) {
      await walk(
        home,
        sessionRel,
        sessionFiles,
        skippedFiles,
        [],
        [],
        undefined,
        sessionRel.length + 1,
      )
      for (const entry of sessionFiles) {
        queue.push({
          base: home,
          entry,
          name: 'dsh-sessions/' + entry.rel.slice(sessionRel.length + 1),
        })
      }
    }
  }
  const total = queue.length
  const fh = await open(checkPath(data, tmpRel).path, 'wx', 0o600)
  let tempKey: string | null = null
  const entries: ZipEntry[] = []
  let offset = 0
  const put = async (entryName: string, data: Buffer, at: Date): Promise<void> => {
    const method = data.length <= DEFLATE_MAX && !STORE_EXT.test(entryName) ? 8 : 0
    const body = method === 8 ? deflateRawSync(data) : data
    const { time, date } = dosTime(at)
    const entry: ZipEntry = {
      name: entryName,
      method,
      time,
      date,
      crc: crc32(data),
      packed: body.length,
      size: data.length,
      offset,
    }
    const head = localHeader(entry)
    if (offset + head.length + body.length > MAX_ZIP)
      throw new Error('数据超过 4GB，一个备份放不下')
    await fh.write(head)
    await fh.write(body)
    offset += head.length + body.length
    entries.push(entry)
  }
  try {
    const temporary = checkPath(data, tmpRel)
    if (!temporary.info || fileId(temporary.info) !== fileId(await fh.stat({ bigint: true })))
      throw unsafePath(tmpRel)
    tempKey = temporary.key
    let done = 0
    let bytes = 0
    for (const item of queue) {
      const entryName = item.name
      if (item.captured && item.captured.length > MAX_FILE)
        throw new Error('记忆数据库过大，无法完整备份')
      const contents = item.captured
        ? { data: item.captured, mtime: now }
        : item.base && item.entry
          ? entryName === 'data/' + sqliteMain
            ? await snapshotDatabase(item.base, item.entry)
            : await readBackupFile(item.base, item.entry).catch(() => null)
          : null
      if (contents) {
        if (bytes + contents.data.length > MAX_EXPANDED) throw new Error('备份展开大小超过限制')
        await put(entryName, contents.data, contents.mtime)
        bytes += contents.data.length
      } else {
        skippedFiles.push(entryName.slice(entryName.indexOf('/') + 1))
      }
      onProgress({ done: ++done, total })
      await new Promise((r) => setImmediate(r))
    }
    const sessions = entries.filter((entry) => entry.name.startsWith('dsh-sessions/')).length
    const manifest: BackupManifest = {
      schema: SCHEMA,
      app: 'aurabot',
      version,
      createdAt: now.toISOString(),
      configOnly: Boolean(configOnly),
      dataDir: root,
      home: homedir(),
      workspaceDir,
      market,
      sessions,
      platform: process.platform,
      files: entries.length,
      bytes,
      skipped: skippedFiles,
      excluded: configOnly ? CONFIG_ONLY_SKIP : [],
    }
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))
    if (manifestBytes.length > MAX_MANIFEST || bytes + manifestBytes.length > MAX_EXPANDED) {
      throw new Error('备份清单或展开大小超过限制')
    }
    await put(MANIFEST, manifestBytes, now)
    if (entries.length > 0xffff) throw new Error('文件太多，一个备份放不下')
    const directorySize = entries.reduce(
      (sum, entry) => sum + 46 + Buffer.byteLength(entry.name),
      0,
    )
    if (directorySize > MAX_DIRECTORY || offset + directorySize + 22 > MAX_ZIP)
      throw new Error('备份目录或文件过大')
    const central = Buffer.concat(entries.map(centralHeader))
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(central.length, 12)
    end.writeUInt32LE(offset, 16)
    await fh.write(Buffer.concat([central, end]))
    await fh.close()
    if (checkPath(data, tmpRel).key !== tempKey) throw unsafePath(tmpRel)
    checkPath(data, finalRel)
    await rename(tmp, final)
    return {
      file: final,
      name,
      files: entries.length - 1,
      bytes,
      skipped: skippedFiles,
      market,
      sessions,
      configOnly: Boolean(configOnly),
    }
  } catch (error) {
    await fh.close().catch(() => {})
    try {
      if (tempKey && checkPath(data, tmpRel).key === tempKey) await rm(tmp, { force: true })
    } catch {}
    throw error
  }
}
