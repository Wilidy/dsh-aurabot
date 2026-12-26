import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdir, mkdtemp, lstat, readdir, rm, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dshHome } from '../index.ts'
import { dirname, join, relative, parse, isAbsolute } from 'node:path'
import { CANVAS_DATA_FOLDER, V2_DATA_FOLDER, storageRoot } from '../version-root.ts'
import { isV1Work } from './v1-files.ts'

const names = new Set(
  `config.json avatar.img personas persona-data memory.sqlite memory.sqlite-wal memory.sqlite-shm
memory.sqlite-journal memories.json memory-json-fallback.json recall-log.json memory-vectors.json
memory-vectors-meta.json local-vectors.json models memory-assets chatlog sessions.json conversation-context
recent-media.json mutes.json reply-status stats.json outbox mood.json purpose speakup.json speakup-reminders.json
stickers sticker-stash.json imagegen video-out diary.json qzone-social.json bili.json bili-shots bili-group-share.json
songs voice-cache voice-rvc local breeze-session.json codex-auth.json tmp usage.json usage-fx.json logs backups
.restore .restore-sessions .restore-pending.json .restore-modules.json modules modules-data autotelic douyin xhs heybox gateway`.split(
    /\s+/,
  ),
)
const exec = promisify(execFile)
export const legacyRoot = () => dirname(storageRoot())
export async function v1Inventory() {
  const root = legacyRoot()
  if (!existsSync(root))
    return {
      names: [],
      backupNames: [],
      revision: '',
      worksRevision: '',
      count: 0,
      bytes: 0,
      backupCount: 0,
    }
  const { all, top, previous } = await legacyEntries(root)
  const hash = createHash('sha256')
  const works = createHash('sha256')
  let count = 0,
    bytes = 0
  async function walk(path: string) {
    const file = join(root, path)
    const s = await lstat(file)
    const stamp = JSON.stringify([path, s.ino, s.size, s.mtimeMs, s.ctimeMs])
    hash.update(stamp)
    if (s.isDirectory()) {
      for (const name of (await readdir(file)).sort()) await walk(join(path, name))
    } else if (s.isFile()) {
      if (isV1Work(dirname(path), path)) works.update(stamp)
      count++
      bytes += s.size
    } else throw Error('旧数据中含链接或特殊文件，请先检查')
  }

  for (const name of top) await walk(name)
  const recognized = count

  const extra = top.length
    ? all.filter(
        (name) =>
          !top.includes(name) &&
          ![CANVAS_DATA_FOLDER, V2_DATA_FOLDER].includes(name.toLowerCase()) &&
          !/^(v2|v1-backups|\.backup|\.git)$/i.test(name) &&
          !/^\.(v2[-.]|v1-clear-)/i.test(name) &&
          !(previous && ['config', 'logs', 'data', 'mappings'].includes(name)),
      )
    : []
  for (const name of extra) await walk(name)
  return {
    names: top,
    backupNames: [...top, ...extra],
    revision: hash.digest('hex'),
    worksRevision: works.digest('hex'),
    count: recognized,
    backupCount: count,
    bytes,
  }
}
type Inventory = Awaited<ReturnType<typeof v1Inventory>>
class ArchiveChanged extends Error {}

async function verify(expected: Inventory) {
  if (!expected.names.length || (await v1Inventory()).revision !== expected.revision)
    throw new ArchiveChanged(
      '备份或清除期间 V1 文件仍有变化，请关闭其他 V1 实例并暂停写入后重新检测。',
    )
}

export async function backupV1(expected: Inventory) {
  await verify(expected)
  const root = legacyRoot()
  const base = join(root, 'v1-backups')
  await mkdir(base, { recursive: true, mode: 0o700 })
  if ((await lstat(base)).isSymbolicLink() || relative(base, await realpath(base)))
    throw Error('备份目录不安全')
  const dest = await mkdtemp(join(base, new Date().toISOString().replace(/[:.]/g, '-') + '-'))
  const archive = join(dest, 'v1.tar.gz')
  async function copy(path: string) {
    const from = join(root, path),
      to = join(dest, 'v1', path)
    const stat = await lstat(from)
    if (stat.isDirectory()) {
      await mkdir(to, { mode: 0o700 })
      for (const name of await readdir(from)) await copy(join(path, name))
    } else if (stat.isFile()) await copyFile(from, to)
    else throw Error('备份路径含链接或特殊文件')
  }
  try {
    await mkdir(join(dest, 'v1'), { mode: 0o700 })
    for (const name of expected.backupNames) await copy(name)
    await verify(expected)
    const tar =
      process.platform === 'win32'
        ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
        : existsSync('/usr/bin/tar')
          ? '/usr/bin/tar'
          : '/bin/tar'
    const options = {
      cwd: dest,
      windowsHide: true,
      env: { ...process.env, TAR_OPTIONS: '', GZIP: '' },
    }
    await exec(tar, ['-czf', 'v1.tar.gz', 'v1'], options)
    await exec(tar, ['-tf', 'v1.tar.gz'], { ...options, maxBuffer: 64 * 1024 * 1024 })
    await verify(expected)
    return archive
  } catch (error) {
    await rm(dest, { recursive: true, force: true })
    if (error instanceof ArchiveChanged) throw error
    throw Error('V1 完整备份失败，未开始导入。请检查磁盘空间、系统 tar 和文件占用。')
  }
}

async function legacyEntries(root: string) {
  for (const protectedDir of [parse(root).root, homedir(), tmpdir(), dshHome(), process.cwd()]) {
    const child = relative(root, protectedDir)
    if (!child || (!isAbsolute(child) && child.split(/[\\/]/)[0] !== '..'))
      throw Error('数据目录不安全')
  }
  if (relative(root, await realpath(root))) throw Error('数据目录不能经过链接')
  const previous = existsSync(join(root, 'config', '.layout-v2'))
  const all = (await readdir(root)).sort()
  const top = all
    .filter(
      (name) =>
        (names.has(name) ||
          /^memories\.migrated-.*\.json$|^memory\.sqlite\.migrating/.test(name)) &&
        !(previous && name === 'logs'),
    )
    .sort()
  if (
    !top.some((name) =>
      /^(personas|persona-data|memory\.sqlite|memories\.json|chatlog|modules-data|douyin|xhs|heybox|gateway|imagegen|video-out|stickers|purpose|local|config\.json)$/.test(
        name,
      ),
    )
  )
    top.length = 0
  return { all, top, previous }
}
export async function hasV1Data() {
  return (await legacyEntries(legacyRoot())).top.length > 0
}
