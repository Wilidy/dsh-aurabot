import {
  closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmdirSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { dshHome } from '../../../src/core/store/index.ts'
import { CANVAS_DATA_FOLDER, storageBase, storageRoot, V2_DATA_FOLDER } from '../../../src/core/store/version-root.ts'
import { ROOT } from '../../../src/core/support/util/root.ts'

const folders = new Set(['config', 'data', 'mappings', 'logs', '.backup'])
const archivePattern = /^\.v2-beta-archive-\d{14}-[\da-zA-Z]{6}$/
const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false })
const identity = (path: string) => {
  const info = stat(path)
  if (!info?.isDirectory() || info.isSymbolicLink() || relative(path, realpathSync.native(path)))
    throw Error('目录不存在或经过链接')
  return [info.dev, info.ino].join('/')
}
function stamp(path: string) {
  const info = stat(path)
  if (!info || info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1n)))
    throw Error('路径不是独立文件或目录')
  return [path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/')
}
function marked(path: string) {
  const config = join(path, 'config')
  if (!stat(config)) return false
  identity(config)
  const marker = join(config, '.layout-v2')
  const info = stat(marker)
  if (!info?.isFile() || info.nlink !== 1n || info.size > 16n) return false
  const fd = openSync(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const file = fstatSync(fd, { bigint: true })
    return file.dev === info.dev && file.ino === info.ino && file.size === info.size &&
      readFileSync(fd, 'utf8').trim() === '2'
  } finally {
    closeSync(fd)
  }
}
function inside(parent: string, child: string) {
  const rel = relative(parent, child)
  return !rel || (!isAbsolute(rel) && rel.split(sep)[0] !== '..')
}
function overlaps(path: string, workspace: string) {
  const absolute = resolve(workspace)
  if (inside(path, absolute) || inside(absolute, path)) return true
  let existing = absolute
  while (!stat(existing)) {
    if (existing === dirname(existing)) return true
    existing = dirname(existing)
  }
  const real = resolve(realpathSync.native(existing), relative(existing, absolute))
  return inside(path, real) || inside(real, path)
}
function archives(parent: string) {
  return readdirSync(parent).filter(name => archivePattern.test(name)).sort().reverse().flatMap(name => {
    const dir = join(parent, name)
    try {
      identity(dir)
      const path = join(dir, 'v2')
      identity(path)
      return marked(path) ? [path] : []
    } catch {
      return []
    }
  })
}

export function inspectBetaData(workspaces: string[]) {
  const active = storageRoot()
  const parent = dirname(active)
  const path = join(parent, 'v2')
  const result = {
    path, active, mixed: '', archives: [] as string[], folders: [] as string[],
    status: 'protected' as 'absent' | 'protected' | 'ready',
    message: '', proof: '',
  }
  const protect = (message: string) => ({ ...result, message })
  try {
    const parentId = identity(parent)
    const activeId = identity(active)
    if (marked(parent)) result.mixed = parent
    result.archives = archives(parent)
    if (!stat(path)) {
      result.status = 'absent'
      result.message = '没有发现独立的旧版 v2 目录。'
      return result
    }
    if (!relative(path, active) || !relative(path, storageBase()))
      return protect('该目录正在使用或被明确指定为数据目录，不能清理。')
    const sourceId = identity(path)
    if (activeId === sourceId || ![CANVAS_DATA_FOLDER, V2_DATA_FOLDER].includes(basename(active).toLowerCase()))
      return protect('无法确认当前版本的独立目录。')
    if (relative(parent, resolve(dshHome(), 'plugins-data', 'aurabot')))
      return protect('此安装使用自定义数据目录，请手动核对，面板不会移动它。')
    for (const name of [CANVAS_DATA_FOLDER, V2_DATA_FOLDER]) {
      const reserved = join(parent, name)
      if (!stat(reserved)) continue
      if (identity(reserved) === sourceId)
        return protect('该目录与正式版或 Canvas 共用，不能清理。')
      for (const folder of ['config', 'data', 'mappings', 'logs']) {
        const current = join(reserved, folder)
        if (stat(current) && overlaps(path, current))
          return protect('其他版本正在引用此目录，不能清理。')
      }
    }
    for (const name of ['config.json', 'logs', 'personas', 'modules-data', 'persona-data', 'memory.sqlite']) {
      const legacy = join(parent, name)
      if (stat(legacy)?.isSymbolicLink() && overlaps(path, legacy))
        return protect('V1 正在引用此目录，不能清理。')
    }
    if ([homedir(), dshHome(), tmpdir(), process.cwd(), ROOT].some(dir => inside(path, resolve(dir))) ||
      workspaces.some(dir => overlaps(path, dir)))
      return protect('该目录与工作区、项目或宿主路径重叠，不能清理。')
    const names = readdirSync(path).sort()
    result.folders = names.filter(name => folders.has(name))
    if (names.some(name => !folders.has(name)))
      return protect('目录中有无法确认归属的项目或待执行操作，已保留原状。')
    for (const name of names) identity(join(path, name))
    if (!marked(path) || !names.includes('data') || !stat(join(path, 'config/global.json'))?.isFile())
      return protect('缺少旧 V2 布局标记、全局配置或数据目录，无法确认归属。')
    if (stat(join(path, 'config/root.json')))
      return protect('发现分组版配置，无法确认是旧 Beta 数据。')
    const files = ['config/.layout-v2', 'config/global.json']
    for (const folder of ['data/framework', 'data/plugins']) {
      if (!stat(join(path, folder))) continue
      identity(join(path, folder))
      files.push(folder)
    }
    if (files.length === 2) return protect('未发现框架或插件数据目录，已保留原状。')
    if (files.includes('data/framework') && readdirSync(join(path, 'data/framework'))
      .some(name => /\.(?:db|sqlite)-(?:wal|journal|shm)$/i.test(name)))
      return protect('发现数据库运行文件，请先关闭旧版并核对数据库状态。')
    for (const file of ['data/framework/dev-build.pid', 'data/framework/dev-build.lock',
      'config/.lock.sqlite-journal', 'config/.lock.sqlite-wal', 'mappings/.sessions.lock.sqlite-wal']) {
      if (stat(join(path, file))) return protect('发现运行或写入痕迹，请先关闭旧版并核对文件。')
    }
    result.proof = JSON.stringify([parentId, activeId, active, sourceId,
      ...['', ...names, ...files].map(name => stamp(join(path, name)))])
    result.status = 'ready'
    result.message = '检测到独立的旧 V2 Beta 数据。请确认已停用旧版，再决定是否清理。'
    return result
  } catch {
    return protect('路径不可读、包含链接或检查时发生变化，无法安全清理。')
  }
}

export function archiveBetaData(workspaces: string[], proof: string) {
  const check = () => {
    const current = inspectBetaData(workspaces)
    if (!proof || current.status !== 'ready' || current.proof !== proof)
      throw Error('检测结果已变化，请重新检测。')
    return current.path
  }
  const path = check()
  const date = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const dir = mkdtempSync(join(dirname(path), '.v2-beta-archive-' + date + '-'))
  const destination = join(dir, 'v2')
  const id = identity(dir)
  try {
    check()
    if (identity(dir) !== id || stat(destination)) throw Error('归档路径已变化。')
    renameSync(path, destination)
    return destination
  } catch (error) {
    try {
      if (identity(dir) === id) rmdirSync(dir)
    } catch {}
    throw error
  }
}
