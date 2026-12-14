import { constants } from 'node:fs'
import { copyFile, realpath, stat, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { taskDirectory } from './workspace.ts'
import { checkedSource } from './local-review.ts'

export async function importWorkspaceFile(
  cfg,
  input: unknown,
  scope?: { target: any; user: string },
  delegated?: () => boolean,
) {
  if (!cfg.files?.enabled) throw Error('请先开启文件发送。')
  if (typeof input !== 'string' || !isAbsolute(input)) throw Error('请提供源文件的绝对路径。')
  const source = delegated ? await checkedSource(input) : await realpath(input)
  const limit = Math.max(1, Number(cfg.files.maxMB) || 50) * 1024 * 1024
  const info = await stat(source)
  if (!info.isFile() || info.size > limit) throw Error('请选择大小在文件发送上限以内的普通文件。')
  const workspace = await taskDirectory(cfg, 'imports', scope)
  const destination = join(workspace, randomUUID() + '-' + basename(source))
  if (delegated && (!delegated() || (await checkedSource(input)) !== source))
    throw Error('文件或授权已变化')
  await copyFile(source, destination, constants.COPYFILE_EXCL)
  if ((await stat(destination)).size > limit) {
    await unlink(destination)
    throw Error('文件超过大小上限。')
  }
  return destination
}
