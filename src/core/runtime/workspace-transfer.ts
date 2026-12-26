import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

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

export function workspaceTransfer(current: () => string) {
  type Receipt = { from: string; to: string; files: Map<string, string>; folders: string[]; expires: number }
  const receipts = new Map<string, Receipt>()
  let busy = false
  return async (body: { from?: string; to?: string; receipt?: string; confirm?: boolean }) => {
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
      const target = String(body.to || '').trim()
      if (!isAbsolute(target) || !body.from || relative(body.from, current())) throw Error('请核对当前工作区和新路径。')
      const origin = resolve(current())
      if (origin === dirname(origin) || !relative(origin, homedir())) throw Error('不能迁移根目录或用户主目录。')
      await mkdir(origin, { recursive: true })
      const from = await directory(origin)
      let parent = resolve(target)
      while (true) {
        try {
          const base = await realpath(parent)
          if (inside(from, resolve(base, relative(parent, target)))) throw Error('两个路径不能重叠。')
          break
        } catch (e) {
          if (e.code !== 'ENOENT' || dirname(parent) === parent) throw e
          parent = dirname(parent)
        }
      }
      await mkdir(target, { recursive: true })
      const to = await directory(target)
      if (inside(from, to) || inside(to, from) || (await readdir(to)).length)
        throw Error('请选择不与原路径重叠的空文件夹。')
      const files = new Map<string, string>()
      const folders: string[] = []
      async function copy(folder: string) {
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
      const receipt = randomUUID()
      receipts.clear()
      receipts.set(receipt, { from, to, files, folders, expires: Date.now() + 600000 })
      return { ok: true, receipt, count: files.size, message: '文件已复制并校验。' }
    } catch (error) {
      return { ok: false, message: error.message || '工作区操作失败，请检查文件权限。' }
    } finally {
      busy = false
    }
  }
}
