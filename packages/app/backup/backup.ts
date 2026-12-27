import { randomUUID } from 'node:crypto'
import { open, mkdir } from 'node:fs/promises'
import { constants, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { dirname, basename, join } from 'node:path'
import { CANVAS_DATA_FOLDER, DIVE_DATA_FOLDER } from '../../../src/core/store/version-root.ts'
import { v2ReleaseKind } from '../../../src/core/runtime/release-policy.ts'
import { storageRoot } from '../../../src/core/store/layout.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { readLegacyMemory } from '../../../src/core/store/migrations/persona-memory.ts'
import { readEntries, readEntry } from './zip-read.ts'
import {
  type Boundary,
  type FileRef,
  errorCode,
  MANIFEST,
  SCHEMA,
  MAX_ZIP,
  memoryPrefix,
  memoryRel,
  fileId,
  sameRenamedFile,
  unsafePath,
  dataBoundary,
  checkPath,
  sqliteMain,
  checkDatabase,
  backupsDir,
  stageDir,
  sessionStage,
  pendingFile,
  verifyFile,
  removeChecked,
  restoreInProgress,
  withRestoreStage,
} from './backup-files.ts'
import type { BackupManifest } from './create-backup.ts'
import { runRestoreMoves, validateRestore } from './apply-restore.ts'

export {
  MANIFEST,
  MAX_ZIP,
  MAX_FILE,
  DEFLATE_MAX,
  MAX_EXPANDED,
  MAX_DIRECTORY,
  MAX_MANIFEST,
  skipped,
  unsafePath,
  sessionDirName,
  safeName,
} from './backup-files.ts'
export {
  type ZipEntry,
  type ZipReadEntry,
  type CreateBackupOptions,
  type BackupResult,
  type ParsedManifest,
  createBackup,
} from './create-backup.ts'
export { applyPendingRestore, pendingModules, setPendingModules } from './apply-restore.ts'

async function openCheckedOutput(
  data: Boundary,
  rel: string,
): Promise<{ file: FileHandle; key: string }> {
  const file = await open(checkPath(data, rel).path, 'wx', 0o600)
  try {
    const opened = await file.stat({ bigint: true })
    const named = checkPath(data, rel)
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      !named.info ||
      fileId(named.info) !== fileId(opened)
    ) {
      throw unsafePath(rel)
    }
    return { file, key: named.key }
  } catch (error) {
    await file.close()
    throw error
  }
}

function publishStage(data: Boundary, job: string): void {
  const plan = [
    { rel: '.restore', name: 'data', directory: true },
    { rel: '.restore-sessions', name: 'sessions', directory: true },
    { rel: '.restore-pending.json', name: 'pending.json', directory: false },
  ].map((item) => ({
    ...item,
    current: checkPath(data, item.rel, { directory: item.directory }),
    incoming: checkPath(data, job + '/' + item.name, { directory: item.directory }),
  }))
  runRestoreMoves((move) => {
    for (const { rel, name, directory, current, incoming } of plan) {
      if (current.info) move(data, { rel, key: current.key }, data, job + '/old-' + name, directory)
      if (incoming.info)
        move(data, { rel: job + '/' + name, key: incoming.key }, data, rel, directory)
    }
  })
}

async function stageBackup(
  path: string,
  received?: { data: Boundary } & FileRef,
  beforePublish?: () => void,
  canvasOnly = false,
): Promise<{ ok: true; files: number } & BackupManifest> {
  const flags =
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (received ? (constants.O_NOFOLLOW ?? 0) : 0)
  const fh = await open(path, flags)
  let data: Boundary | undefined
  let job: string | undefined
  let keepJob = false
  try {
    const opened = await fh.stat({ bigint: true })
    if (!opened.isFile() || opened.size > BigInt(MAX_ZIP)) throw new Error('不是有效的备份文件')
    if (received && fileId(verifyFile(received.data, received).info) !== fileId(opened))
      throw unsafePath(received.rel)
    const entries = await readEntries(fh, Number(opened.size))
    const head = entries.find((entry) => entry.name === MANIFEST)
    if (!head) throw new Error('这不是 Aurabot 的备份文件')
    if (!entries.some((entry) => entry.name === 'data/config.json'))
      throw new Error('备份里没有配置文件')
    const manifest = JSON.parse((await readEntry(fh, head)).toString('utf8')) as BackupManifest
    if (canvasOnly && (v2ReleaseKind('v' + manifest.version) !== 'canvas' || manifest.configOnly))
      throw Error('请选择 Canvas 导出的完整备份。')
    if (manifest.schema !== SCHEMA || manifest.app !== 'aurabot')
      throw new Error('这个备份的格式认不出来，先更新插件')
    const {
      createdAt,
      version,
      dataDir: oldData,
      home,
      workspaceDir,
      platform,
      market = [],
      sessions = 0,
    } = manifest
    if (
      [oldData, home, workspaceDir].some(
        (value) => value !== undefined && typeof value !== 'string',
      ) ||
      !Array.isArray(market) ||
      market.some((id) => typeof id !== 'string')
    )
      throw new Error('备份清单格式无效')

    await mkdir(dataDir(), { recursive: true })
    data = dataBoundary(storageRoot())
    job = '.restore-stage-' + randomUUID() + '.tmp'
    mkdirSync(checkPath(data, job, { directory: true }).path, { mode: 0o700 })
    let configRef: FileRef | undefined
    let files = 0
    for (const entry of entries) {
      if (entry === head) continue
      const session = entry.name.startsWith('dsh-sessions/')
      const rel = job + '/' + (session ? 'sessions/' : 'data/') + entry.name.slice(session ? 13 : 5)
      checkPath(data, rel.slice(0, rel.lastIndexOf('/')), { directory: true, create: true })
      const { file, key } = await openCheckedOutput(data, rel)
      try {
        await readEntry(fh, entry, file)
      } finally {
        await file.close()
      }
      verifyFile(data, { rel, key })
      if (entry.name === 'data/config.json') configRef = { rel, key }
      files++
    }

    const names = new Set(entries.map((entry) => entry.name))
    if (!configRef) throw Error('备份里没有配置文件')
    validateRestore(readFileSync(verifyFile(data, configRef).path, 'utf8'), version,
      [...names].filter(name => name.startsWith('data/')).map(name => name.slice(5)))
    if (names.has('data/' + sqliteMain))
      checkDatabase(checkPath(data, job + '/data/' + sqliteMain).path)
    const legacyRoots = new Set(
      [...names]
        .filter(
          (name) =>
            name.startsWith('data/') &&
            ['memory.sqlite', 'memories.json'].includes(memoryRel(name.slice(5))),
        )
        .map((name) => memoryPrefix(name.slice(5))),
    )
    for (const prefix of legacyRoots) {
      if (names.has('data/' + prefix + 'memory-restore.json')) continue
      const rel = job + '/data' + (prefix ? '/' + prefix.slice(0, -1) : '')
      const dir = checkPath(data, rel, { directory: true }).path
      const state = await readLegacyMemory(dir)
      if (!state) continue
      const target = rel + '/memory-restore.json'
      const { file, key } = await openCheckedOutput(data, target)
      try {
        await file.writeFile(JSON.stringify(state))
      } finally {
        await file.close()
      }
      verifyFile(data, { rel: target, key })
    }
    const current = await fh.stat({ bigint: true })
    if (
      opened.size !== current.size ||
      opened.mtimeNs !== current.mtimeNs ||
      opened.ctimeNs !== current.ctimeNs
    ) {
      throw new Error('备份文件在读取期间已变化')
    }
    const pending = job + '/pending.json'
    const { file, key } = await openCheckedOutput(data, pending)
    try {
      await file.writeFile(
        JSON.stringify(
          {
            at: Date.now(),
            files,
            createdAt,
            version,
            dataDir: oldData,
            home,
            workspaceDir,
            platform,
            market,
            sessions,
          },
          null,
          2,
        ),
      )
    } finally {
      await file.close()
    }
    verifyFile(data, { rel: pending, key })
    beforePublish?.()
    publishStage(data, job)
    return {
      ok: true,
      files,
      schema: SCHEMA,
      app: 'aurabot',
      createdAt,
      version,
      platform,
      market,
      sessions,
      skipped: manifest.skipped || [],
    }
  } catch (error) {
    keepJob = errorCode(error) === 'RESTORE_ROLLBACK_FAILED'
    throw error
  } finally {
    if (job && !keepJob) removeChecked(data, job, true)
    await fh.close()
  }
}

function canvasArchive() {
  const root = storageRoot()
  if (basename(root).toLowerCase() !== DIVE_DATA_FOLDER) return
  const data = dataBoundary(dirname(root))
  const folder = CANVAS_DATA_FOLDER + '/.backup/zips'
  const dir = checkPath(data, folder, { directory: true })
  if (!dir.info) return
  const name = readdirSync(dir.path).filter(n => /^aurabot-backup-\d{8}-\d{4}\.zip$/.test(n)).sort().pop()
  if (!name) return
  const rel = folder + '/' + name
  const file = checkPath(data, rel)
  if (!file.info || file.info.nlink !== 1n || !file.key) throw unsafePath(rel)
  return {
    file: { data, rel, key: file.key },
    path: file.path,
    summary: { name, bytes: Number(file.info.size), at: Number(file.info.mtimeMs) },
  }
}

export function latestCanvasBackup() {
  try {
    return canvasArchive()?.summary
  } catch {
    return undefined
  }
}

export function stageCanvasBackup(selected: { name: string; bytes: number; at: number }, check: () => void) {
  return withRestoreStage(async () => {
    const archive = canvasArchive()
    if (!archive || archive.summary.name !== selected?.name || archive.summary.at !== selected.at ||
        archive.summary.bytes !== selected.bytes) throw Error('Canvas 备份已变化，请刷新后重新确认。')
    return stageBackup(archive.path, archive.file, () => {
      verifyFile(archive.file.data, archive.file)
      check()
    }, true)
  })
}

export function stageRestore(path: string, beforePublish?: () => void): Promise<{ ok: true; files: number } & BackupManifest> {
  return withRestoreStage(() => stageBackup(path, undefined, beforePublish))
}

export function cancelRestore(): void {
  if (restoreInProgress) throw new Error('另一个备份正在暂存')
  rmSync(stageDir(), { recursive: true, force: true })
  rmSync(sessionStage(), { recursive: true, force: true })
  rmSync(pendingFile(), { force: true })
}

export function pendingRestore(): BackupManifest | null {
  try {
    return JSON.parse(readFileSync(pendingFile(), 'utf8')) as BackupManifest
  } catch {
    return null
  }
}

export function listBackups() {
  try {
    return readdirSync(backupsDir())
      .filter((n) => n.endsWith('.zip') && n !== 'incoming.zip')
      .map((name) => {
        const st = statSync(join(backupsDir(), name))
        return { name, bytes: st.size, at: st.mtimeMs }
      })
      .sort((a, b) => b.at - a.at)
  } catch (error) {
    return []
  }
}

export function stageReceivedBackup(buf, name = 'incoming.zip') {
  return withRestoreStage(async () => {
    if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_ZIP)
      throw new Error('备份文件大小无效')
    if (name !== 'incoming.zip' && !/^aurabot-(?:backup|config)-\d{8}-\d{4}\.zip$/u.test(name)) {
      throw new Error('备份文件名不对')
    }
    await mkdir(dataDir(), { recursive: true })
    const data = dataBoundary(storageRoot())
    checkPath(data, 'backups', { directory: true, create: true })
    const rel = 'backups/' + name
    const target = checkPath(data, rel)
    const temporary = 'backups/.receive-' + randomUUID() + '.tmp'
    const { file, key } = await openCheckedOutput(data, temporary)
    try {
      try {
        await file.writeFile(buf)
        await file.sync()
      } finally {
        await file.close()
      }
      const source = verifyFile(data, { rel: temporary, key })
      if (checkPath(data, rel).key !== target.key) throw unsafePath(rel)
      renameSync(source.path, target.path)
      const published = checkPath(data, rel)
      if (!published.info || !sameRenamedFile(source.info, published.info)) throw unsafePath(rel)
      return await stageBackup(published.path, { data, rel, key: published.key })
    } finally {
      try {
        if (checkPath(data, temporary).key === key) removeChecked(data, temporary)
      } catch {}
    }
  })
}
