import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'

const followed = new Map<string, string>()

// 用户可能把数据目录（或它的上级）做成软链接或 Windows 目录联接，
// 比如把 plugins-data/aurabot 挪到另一块盘。这里在入口处一次性换成真实路径，
// 之后的检查都基于真实路径，数据目录内部仍然不允许出现链接。
// 路径上没有链接时原样返回，避免把 Windows 短文件名等展开成另一种写法。
export function followLinks(path: string) {
  const cached = followed.get(path)
  if (cached) return cached
  let existing = path
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = dirname(existing)
    if (parent === existing) return path
    existing = parent
  }
  let linked = false
  for (let at = existing; ; at = dirname(at)) {
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) linked = true
    if (dirname(at) === at) break
  }
  if (!linked) {
    if (existing === path) followed.set(path, path)
    return path
  }
  let real: string
  try {
    real = realpathSync.native(existing)
  } catch {
    return path
  }
  const result = join(real, relative(existing, path))
  followed.set(path, result)
  return result
}

export function storageBase() {
  return followLinks(
    resolve(
      process.env.AURABOT_DATA_DIR ||
        join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot'),
    ),
  )
}

export function storageRoot() {
  const base = storageBase()
  return basename(base) === 'v2' ? base : join(base, 'v2')
}
