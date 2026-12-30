import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { workspaceLayout } from '../config/workspace.ts'

async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
function inside(dir: string, file: string) {
  const path = relative(dir, file)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}
async function directory(path: string) {
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('请选择普通文件夹，不能是链接。')
  return realpath(path)
}

async function inspectFolder(path: string) {
  // Resolve the nearest existing parent before mkdir. A junction on D: may
  // otherwise create even a previously nonexistent destination on C:.
  const full = resolve(path)
  let parent = full
  while (true) {
    const info = await lstat(parent).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (info) {
      if (!info.isDirectory() && !info.isSymbolicLink()) throw Error('工作区路径不是文件夹：' + parent)
      const physical = await directory(await realpath(parent))
      const actual = resolve(physical, relative(parent, full))
      const alias = process.platform === 'darwin' && ['/tmp', '/var', '/etc'].some(base =>
        inside(base, full) && !relative('/private' + full, actual))
      return { actual, exists: parent === full, linked: !alias && !!relative(full, actual) }
    }
    if (dirname(parent) === parent) throw Error('找不到工作区所在的卷。')
    parent = dirname(parent)
  }
}

function avoidRoots(path: string) {
  if (path === dirname(path) || !relative(path, homedir())) throw Error('不能把根目录或用户主目录用作迁移路径。')
}

// Called on both the copy route and the independent “switch only” save path.
export async function workspaceDestination(input: unknown) {
  const requested = String(input ?? '').trim()
  if (!isAbsolute(requested)) throw Error('请填写工作区的完整路径。')
  const { chat, tools } = workspaceLayout({ workspaceDir: resolve(requested) })
  for (const folder of [chat, tools]) {
    avoidRoots(folder)
    const info = await inspectFolder(folder)
    if (info.linked)
      throw Error('目标路径经过目录链接：' + folder + ' → ' + info.actual + '。请选择实际文件夹，原链接未改动。')
  }
  return chat
}

interface TransferRequest {
  from?: string
  to?: string
  preview?: boolean
  sourceReal?: string
  receipt?: string
  confirm?: boolean
}
export function workspaceTransfer(current: () => string) {
  type Receipt = { from: string; to: string; files: Map<string, string>; folders: string[]; expires: number }
  const receipts = new Map<string, Receipt>()
  let busy = false
  return async (body: TransferRequest) => {
    if (busy) return { ok: false, message: '工作区正在迁移，请稍后重试。' }
    busy = true
    try {
      for (const [id, item] of receipts) if (item.expires < Date.now()) receipts.delete(id)
      if (body.receipt) {
        const item = receipts.get(body.receipt)
        if (!item || body.confirm !== true) throw Error('清理确认无效或已过期。')
        receipts.delete(body.receipt)
        const { from, to, files, folders } = item
        const active = await directory(current())
        if (active !== to || await directory(from) !== from) throw Error('工作区已变更，未清理原文件。')
        for (const [name, hash] of files) {
          for (const base of [from, to]) {
            const path = join(base, name)
            if (!(await lstat(path)).isFile() || await realpath(path) !== path || await digest(path) !== hash)
              throw Error('复制后文件已变化，停止清理。')
          }
        }
        for (const [name, hash] of files) {
          const path = join(from, name)
          const copy = join(to, name)
          if (await realpath(path) !== path || await realpath(copy) !== copy ||
              await digest(path) !== hash || await digest(copy) !== hash) throw Error('文件已变化，停止清理。')
          await unlink(path)
        }
        for (const name of folders) {
          const path = join(from, name)
          if (await realpath(path) === path) await rmdir(path).catch(() => {})
        }
        return { ok: true, message: '已清理迁移过的原文件。' }
      }
      const origin = resolve(current())
      if (!body.from || !isAbsolute(body.from) || relative(body.from, origin))
        throw Error('当前工作区已更改，请刷新后再迁移。')
      const target = await workspaceDestination(body.to)
      const source = await inspectFolder(origin)
      const destination = await inspectFolder(target)
      const overlap = inside(source.actual, destination.actual) || inside(destination.actual, source.actual)
      const populated = destination.exists && !!(await readdir(target)).length
      const reason = overlap ? '两个目录相同或有包含关系' : populated ? '新目录已有文件' : ''
      if (body.preview) return {
        ok: true, from: origin, sourceReal: source.actual, linked: source.linked,
        to: target, canCopy: !reason && source.exists, reason: reason || (!source.exists ? '原目录尚未创建' : ''),
      }
      if ((source.linked || body.sourceReal) && (!body.sourceReal || relative(body.sourceReal, source.actual)))
        throw Error('原目录的实际位置已改变，请重新确认迁移方向。')
      if (reason) throw Error(reason + '。请使用不重叠的空目录。')
      avoidRoots(source.actual)
      if (!source.exists) return { ok: true, count: 0, message: '原目录尚未创建，没有需要复制的文件。' }
      const from = await directory(source.actual)
      await mkdir(target, { recursive: true })
      const to = await directory(target)
      if (relative(destination.actual, to) || inside(from, to) || inside(to, from) || (await readdir(to)).length)
        throw Error('新目录已变化，请重新选择空文件夹。')
      const files = new Map<string, string>()
      const folders: string[] = []
      async function copy(folder: string) {
        for (const base of [from, to]) {
          const path = join(base, folder)
          if (relative(await directory(path), path)) throw Error('迁移路径已变化，原件已保留。')
        }
        for (const row of await readdir(join(from, folder), { withFileTypes: true })) {
          const name = join(folder, row.name)
          const source = join(from, name)
          const dest = join(to, name)
          if (row.isDirectory()) {
            await mkdir(dest)
            await copy(name)
            folders.push(name)
          } else if (row.isFile()) {
            await copyFile(source, dest, constants.COPYFILE_EXCL)
            const hash = await digest(source)
            if (hash !== await digest(dest)) throw Error('文件校验失败，原文件已保留。')
            files.set(name, hash)
          } else throw Error('检测到链接或特殊文件，已停止复制。原文件已保留。')
        }
      }
      await copy('')
      receipts.clear()
      if (source.linked) return { ok: true, count: files.size, message: '已复制并校验。原链接和原件均已保留。' }
      const receipt = randomUUID()
      receipts.set(receipt, { from, to, files, folders, expires: Date.now() + 600000 })
      return { ok: true, receipt, count: files.size, message: '文件已复制并校验。' }
    } catch (error) {
      return { ok: false, message: error.message || '工作区操作失败，请检查文件权限。' }
    } finally {
      busy = false
    }
  }
}
