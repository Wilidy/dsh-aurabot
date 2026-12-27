import { randomUUID } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { parse } from 'node:path'
import { storageRoot, organized } from '../../../src/core/store/layout.ts'
import { verifyInstanceOwner } from '../../../src/core/store/instance-data.ts'
import { usesCanvasLayout } from '../../../src/core/runtime/release-policy.ts'
import { type ReusablePolicy, packageName, UUID } from '../../../src/core/config/canvas/tree.ts'
import { backupSettings, validateCanvasBackup } from '../../../src/core/config/state/files.ts'
import { dshHome } from '../../../src/core/store/index.ts'
import { MEMORY_FILES } from '../../../src/core/store/migrations/persona-memory.ts'
import {
  type Boundary,
  type FileRef,
  errorCode,
  memoryPrefix,
  memoryRel,
  skipped,
  sameRenamedFile,
  unsafePath,
  dataBoundary,
  checkPath,
  sqliteMain,
  sidecars,
  checkDatabase,
  modulesFile,
  sessionDirName,
  verifyFile,
  removeChecked,
  restoreInProgress,
} from './backup-files.ts'
import type { BackupManifest } from './create-backup.ts'

function listFiles(base: Boundary, rel: string, out: FileRef[] = []): FileRef[] {
  const dir = checkPath(base, rel, { directory: true })
  if (!dir.info) throw unsafePath(rel)
  for (const item of readdirSync(dir.path, { withFileTypes: true })) {
    const child = rel + '/' + item.name
    if (item.isDirectory()) listFiles(base, child, out)
    else {
      const file = checkPath(base, child)
      if (!file.info || file.info.nlink !== 1n) throw unsafePath(child)
      out.push({ rel: child, key: file.key })
    }
  }
  return out
}

function moveChecked(
  source: Boundary,
  file: FileRef,
  destination: Boundary,
  rel: string,
  directory = false,
): FileRef {
  const parent = rel.slice(0, Math.max(0, rel.lastIndexOf('/')))
  checkPath(destination, parent, { directory: true, create: true })
  const from = checkPath(source, file.rel, { directory })
  const to = checkPath(destination, rel, { directory, create: !directory })
  if (from.key !== file.key || to.info) throw unsafePath(rel)
  let copied = false
  try {
    renameSync(from.path, to.path)
  } catch (error) {
    if (directory || errorCode(error) !== 'EXDEV') throw error
    if (checkPath(source, file.rel).key !== file.key || checkPath(destination, rel).info)
      throw unsafePath(rel)
    copyFileSync(from.path, to.path, constants.COPYFILE_EXCL)
    if (checkPath(source, file.rel).key !== file.key) throw unsafePath(file.rel)
    rmSync(from.path)
    copied = true
  }
  const moved = checkPath(destination, rel, { directory })
  if (!moved.info || (!copied && !(from.info && sameRenamedFile(from.info, moved.info))))
    throw unsafePath(rel)
  return { rel, key: moved.key }
}

type MoveFn = (
  source: Boundary,
  file: FileRef,
  destination: Boundary,
  rel: string,
  directory?: boolean,
) => void

interface MovedStep {
  source: Boundary
  file: FileRef
  destination: Boundary
  placed: FileRef
  directory: boolean
}

export function runRestoreMoves(run: (move: MoveFn) => void): void {
  const moved: MovedStep[] = []
  const move: MoveFn = (source, file, destination, rel, directory = false) => {
    const placed = moveChecked(source, file, destination, rel, directory)
    moved.push({ source, file, destination, placed, directory })
  }
  try {
    run(move)
  } catch (error) {
    const failed: string[] = []
    for (const step of moved.reverse()) {
      try {
        moveChecked(step.destination, step.placed, step.source, step.file.rel, step.directory)
      } catch {
        failed.push(String(step.file.rel))
      }
    }
    if (failed.length) {
      throw Object.assign(
        new Error('恢复中断，无法安全回退：' + failed.join(', '), { cause: error }),
        { code: 'RESTORE_ROLLBACK_FAILED' },
      )
    }
    throw error
  }
}

function finalConfig(
  data: Boundary,
  file: FileRef,
  info: BackupManifest,
  root: string,
  workspaceDir?: string | null,
): string | null {
  const original = readFileSync(verifyFile(data, file).path, 'utf8')
  const esc = (s: string): string => JSON.stringify(s).slice(1, -1)
  const adjusted =
    info.dataDir && info.dataDir !== root
      ? original.replaceAll(esc(info.dataDir), esc(root))
      : original
  const parsed: unknown = JSON.parse(adjusted)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('备份配置格式无效')

  const config = parsed as Record<string, unknown>
  const revoked = Object.hasOwn(config, 'ownerAuthorization')
  if (revoked) delete config.ownerAuthorization
  if (workspaceDir) return JSON.stringify({ ...parsed, workspaceDir }, null, 2)
  if (revoked) return JSON.stringify(config, null, 2)
  return adjusted === original ? null : adjusted
}

function preparedFile(data: Boundary, rel: string, content: string): FileRef {
  writeFileSync(checkPath(data, rel).path, content, { flag: 'wx', mode: 0o600 })
  return { rel, key: checkPath(data, rel).key }
}

export function validateRestore(text: string, version: string | undefined, paths: string[], reusable?: ReusablePolicy) {
  if (sidecars.some(name => paths.includes(name)) && usesCanvasLayout(version ?? ''))
    throw Error('分组备份中不应包含 SQLite 独立日志，请重新导出')
  if (!organized()) return
  const saved = JSON.parse(text)
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw Error('备份配置格式无效')
  const files = paths.filter(rel => rel.split('/')[0].toLowerCase() === 'instances')
  if (!Object.hasOwn(saved, '$canvas') && !files.length && !usesCanvasLayout(version ?? '')) return
  const owners = new Map<string, string>()
  for (const row of validateCanvasBackup(saved, reusable)) {
    verifyInstanceOwner(storageRoot(), row.id, row.uuid)
    owners.set(row.uuid, packageName(row.id))
  }
  for (const rel of files) {
    const [name, id, sub, ...tail] = rel.split('/')
    if (name !== 'instances' || !UUID.test(id) || !owners.has(id) || sub !== 'data' || !tail.length ||
        skipped(['modules-data', owners.get(id), ...tail].join('/')))
      throw unsafePath(rel)
  }
}

export function applyPendingRestore(now = Date.now(), reusable?: ReusablePolicy): number {
  if (restoreInProgress) throw new Error('另一个备份正在暂存')
  const root = storageRoot()
  if (!existsSync(root)) return 0
  const data = dataBoundary(root)
  const pendingRel = '.restore-pending.json'
  const pending = checkPath(data, pendingRel)
  if (!pending.info) return 0
  const info = JSON.parse(readFileSync(pending.path, 'utf8')) as BackupManifest
  const keep = 'backups/pre-restore-' + now
  const files = listFiles(data, '.restore').map((file) => ({
    file,
    rel: organized() && file.rel.startsWith('.restore/modules/')
      ? 'backups/imported-' + now + '/' + file.rel.slice('.restore/'.length)
      : file.rel.slice('.restore/'.length),
  }))
  const config = files.find(({ rel }) => rel === 'config.json')
  if (!config) throw unsafePath('config.json')

  const restoreMemory = new Set<string>(
    files
      .filter(({ rel }) =>
        ['memory.sqlite', 'memories.json', 'memory-restore.json'].includes(memoryRel(rel)),
      )
      .map(({ rel }) => memoryPrefix(rel)),
  )
  const restoredMemory = (rel: string): boolean =>
    MEMORY_FILES.includes(memoryRel(rel)) && restoreMemory.has(memoryPrefix(rel))
  const targets = new Set<string>(files.map(({ rel }) => rel))
  for (const prefix of restoreMemory) for (const rel of MEMORY_FILES) targets.add(prefix + rel)
  const sqlite = files.find(({ rel }) => rel === sqliteMain)
  if (sqlite) {
    checkDatabase(verifyFile(data, sqlite.file).path)
    for (const name of sidecars) targets.add(name)
  }
  const modulesRel = '.restore-modules.json'
  targets.add(modulesRel)

  const originals = new Map<string, FileRef>()
  for (const rel of targets) {
    const current = checkPath(data, rel)
    if (checkPath(data, keep + '/' + rel).info) throw unsafePath(rel)
    if (current.info) originals.set(rel, { rel, key: current.key })
  }
  const sessions = planSessionRestore(data, info)
  const configText = finalConfig(data, config.file, info, root, sessions?.target)
  validateRestore(configText ?? readFileSync(verifyFile(data, config.file).path, 'utf8'),
    info.version, files.map(({ rel }) => rel), reusable)
  const job = '.restore-apply-' + randomUUID() + '.tmp'
  mkdirSync(checkPath(data, job, { directory: true }).path, { mode: 0o700 })
  let keepJob = false
  try {
    if (configText !== null) config.file = preparedFile(data, job + '/config.json', configText)
    const modules = info.market?.length
      ? preparedFile(data, job + '/modules.json', JSON.stringify(info.market))
      : null
    const priorConfig =
      organized() && !checkPath(data, 'config.json').info
        ? preparedFile(data, job + '/previous-config.json', JSON.stringify(backupSettings()))
        : undefined
    runRestoreMoves((move) => {
      if (priorConfig) move(data, priorConfig, data, keep + '/config.json')
      const saveOriginal = (rel: string): void => {
        const current = originals.get(rel)
        if (current) move(data, current, data, keep + '/' + rel)
      }
      if (sqlite) for (const name of sidecars) if (!files.some(({ rel }) => rel === name)) saveOriginal(name)
      for (const prefix of restoreMemory) for (const rel of MEMORY_FILES) saveOriginal(prefix + rel)
      for (const { file, rel } of files) {
        if (!restoredMemory(rel)) saveOriginal(rel)
        move(data, file, data, rel)
      }
      if (sessions?.target) {
        mkdirSync(sessions.target, { recursive: true })
        for (const { file, rel } of sessions.files) {
          if (!checkPath(sessions.home, rel).info) move(data, file, sessions.home, rel)
        }
      }
      saveOriginal(modulesRel)
      if (modules) move(data, modules, data, modulesRel)

      move(data, { rel: pendingRel, key: pending.key }, data, job + '/committed.json')
    })
    if (sessions) removeChecked(data, '.restore-sessions', true)
    removeChecked(data, '.restore', true)
    return files.length
  } catch (error) {
    keepJob = errorCode(error) === 'RESTORE_ROLLBACK_FAILED'
    throw error
  } finally {
    if (!keepJob) removeChecked(data, job, true)
  }
}

interface SessionRestorePlan {
  target: string | null
  home: Boundary
  files: Array<{ file: FileRef; rel: string }>
}

function planSessionRestore(data: Boundary, info: BackupManifest): SessionRestorePlan | null {
  if (!info.workspaceDir || !checkPath(data, '.restore-sessions', { directory: true }).info)
    return null
  let target = info.workspaceDir
  if (info.home && target.toLowerCase().startsWith(info.home.toLowerCase()))
    target = homedir() + target.slice(info.home.length)
  if (!existsSync(parse(target).root)) return { target: null, home: data, files: [] }
  const homeRoot = dshHome()
  mkdirSync(homeRoot, { recursive: true })
  const home = dataBoundary(homeRoot)
  const directory = 'sessions/' + sessionDirName(target)
  const files = listFiles(data, '.restore-sessions').map((file) => {
    const rel = directory + '/' + file.rel.slice('.restore-sessions/'.length)
    checkPath(home, rel)
    return { file, rel }
  })
  return { target, home, files }
}

export function pendingModules(): string[] {
  try {
    return JSON.parse(readFileSync(modulesFile(), 'utf8')) as string[]
  } catch {
    return []
  }
}

export function setPendingModules(list: string[]): void {
  if (list.length) writeFileSync(modulesFile(), JSON.stringify(list))
  else rmSync(modulesFile(), { force: true })
}
