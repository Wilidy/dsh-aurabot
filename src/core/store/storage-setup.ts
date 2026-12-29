import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ROOT } from '../support/util/root.ts'
import { validateStorageRoot } from './layout.ts'
import { defaultStorageBase, savedDirectory, storageFolder, storageRoot } from './version-root.ts'

export function needsStorageSetup() {
  if (process.env.AURABOT_DATA_DIR || savedDirectory()) return false
  const root = storageRoot()
  // 旧安装没有位置文件。保留尚未整理的旧布局，避免误开一个空库。
  return !existsSync(root) || !readdirSync(root).length
}

function inside(parent: string, path: string) {
  const rel = relative(parent, path)
  return !isAbsolute(rel) && rel.split(sep)[0] !== '..'
}

export function prepareDirectory(value: unknown) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!isAbsolute(raw) || /[\x00-\x1f]/.test(raw) ||
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(raw)))
    throw Error('请输入宿主机上本地文件夹的绝对路径。')
  const legacy = defaultStorageBase()
  const base = relative(legacy, resolve(raw)) ? resolve(raw) : legacy
  const root = join(base, storageFolder)
  if (base === dirname(base) || inside(ROOT, base) ||
      (inside(legacy, base) && relative(legacy, base)))
    throw Error('请选择独立的数据文件夹，避开磁盘根目录、插件安装目录和旧数据子目录。')
  validateStorageRoot(root)
  let ancestor = base
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor)
  if (relative(ancestor, realpathSync.native(ancestor))) throw Error('请直接选择真实目录，不能经过链接。')
  if (base !== legacy && existsSync(join(base, 'config/.layout-v2')))
    throw Error('已选中版本数据目录，请选择它的上一级文件夹。')
  const target = lstatSync(root, { throwIfNoEntry: false })
  if (target && (!target.isDirectory() || relative(root, realpathSync.native(root))))
    throw Error('目标数据目录必须是实际文件夹。')
  if (target && readdirSync(root).length && !existsSync(join(root, 'config/.layout-v2')))
    throw Error('目标子目录已有其他文件，请换一个空文件夹。')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const probe = join(root, '.write-' + randomUUID())
  writeFileSync(probe, '', { flag: 'wx', mode: 0o600 })
  unlinkSync(probe)
  return base
}
