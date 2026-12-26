import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
} from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { CANVAS_DATA_FOLDER, V2_DATA_FOLDER } from './version-root.ts'

const owned = ['config', 'data', 'logs', 'mappings']
const transient = new Set([
  'config/.lock.sqlite',
  'mappings/.sessions.lock.sqlite',
  'data/framework/dev-build.pid',
  'data/framework/dev-build.lock',
])

export function importPreviousV2(root: string) {
  const parent = dirname(root)
  mkdirSync(parent, { recursive: true })
  if (relative(parent, realpathSync.native(parent)))
    throw Error('数据目录不能经过符号链接：' + parent)
  const existing = lstatSync(root, { throwIfNoEntry: false })
  if (existing && (!existing.isDirectory() || relative(root, realpathSync.native(root))))
    throw Error('v2 数据目录不能是链接：' + root)
  if ([CANVAS_DATA_FOLDER, V2_DATA_FOLDER].includes(basename(root).toLowerCase()) || existsSync(join(root, 'config/.layout-v2'))) return
  const marker = join(parent, 'config', '.layout-v2')
  if (
    !existsSync(marker) ||
    lstatSync(join(parent, 'config')).isSymbolicLink() ||
    !lstatSync(marker).isFile() ||
    readFileSync(marker, 'utf8').trim() !== '2'
  )
    return

  if (existing && readdirSync(root).length)
    throw Error('发现未初始化的 v2 目录，请先备份并移出：' + root)
  const stage = mkdtempSync(join(parent, '.v2-import-'))
  const snapshots = new Map<string, string>()
  const stamp = (info: ReturnType<typeof lstatSync>) =>
    [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
  function copy(rel: string) {
    if (transient.has(rel) || /^config\/\.lock\.sqlite-(wal|shm|journal)$/.test(rel)) return
    const source = join(parent, rel)
    const info = lstatSync(source)
    snapshots.set(source, stamp(info))

    if (
      info.isSymbolicLink() &&
      /^data\/homes\/(?:@?[^/]+\/)?[^/]+\/(?:instances\/[^/]+\/)?(?:data|dist)$/.test(rel)
    )
      return
    if (info.isDirectory()) {
      mkdirSync(join(stage, rel), { mode: info.mode })
      for (const name of readdirSync(source)) copy(rel + '/' + name)
    } else if (info.isFile()) {
      copyFileSync(source, join(stage, rel))
    } else {
      throw Error('旧版 v2 数据含有链接或特殊文件，无法独立复制：' + source)
    }
  }
  try {
    for (const name of owned)
      if (lstatSync(join(parent, name), { throwIfNoEntry: false })) copy(name)
    for (const [path, before] of snapshots) {
      if (before !== stamp(lstatSync(path)))
        throw Error('迁移期间旧版数据发生变化，请停止旧实例后重试：' + path)
    }
    let removed = false
    try {
      if (existing) {
        const current = lstatSync(root)
        if (!current.isDirectory() || current.dev !== existing.dev || current.ino !== existing.ino)
          throw Error('迁移期间 v2 目录被替换：' + root)
        rmdirSync(root)
        removed = true
      }
      renameSync(stage, root)
    } catch (error) {
      const target = lstatSync(root, { throwIfNoEntry: false })
      if (removed && !target) mkdirSync(root, { mode: existing?.mode })
      if (!target?.isDirectory() || !existsSync(join(root, 'config', '.layout-v2'))) throw error
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
