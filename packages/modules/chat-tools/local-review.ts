import { isAbsolute, relative, resolve } from 'node:path'
import { lstat, open, realpath } from 'node:fs/promises'
import { hasOwnerAccess } from '../../../src/core/config/owners.ts'
import { hasFullAccess, permits } from '../../../src/core/config/permissions.ts'
import { workspaceDirOf } from '../../../src/core/config/workspace.ts'

type Operation = 'localRead' | 'localSend' | 'localWrite'

export async function checkedSource(file: string) {
  const source = await realpath(file)
  const info = await lstat(source)
  if (relative(resolve(file), source) || !info.isFile() || info.nlink !== 1)
    throw Error('仅允许读取真实目录中的普通文件，不能通过链接访问')
  return source
}

export function createFileReview(ctx) {
  let disposed = false
  ctx.on?.('dispose', () => { disposed = true })
  return async function review({ bot, target, session }, operation: Operation, file: unknown) {
    const user = session.userId
    const rank = session.authority
    const self = bot.selfId
    const workspace = workspaceDirOf(ctx.root.config)
    if (!hasFullAccess(rank) || !user || !self || (target.type === 'private' && user !== target.id)) return
    const valid = () => {
      const live = ctx.root.config
      return !disposed && session.platformTurn && session.userId === user && session.authority === rank &&
        permits(live, rank, operation) && live.files?.enabled && workspaceDirOf(live) === workspace &&
        bot.selfId === self && bot.status === 'online' && ctx.bots.get(target.botId, target.platform) === bot &&
        hasOwnerAccess(live, user, target.platform, target.botId)
    }
    if (
      typeof file !== 'string' ||
      !isAbsolute(file) ||
      file.length > 1024 ||
      /^(?:\\\\|\/\/)|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(file)
    )
      return
    return valid() ? valid : undefined
  }
}

export async function editText(file: string, content: string, valid: () => boolean) {
  const info = await lstat(file)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 1024 * 1024 ||
    (await realpath(file)) !== file
  )
    throw Error('仅可修改小型普通文本文件')
  const handle = await open(file, 'r+')
  try {
    const live = await handle.stat()
    if (live.ino !== info.ino || live.dev !== info.dev || !valid()) throw Error('文件或授权已变化')
    const bytes = Buffer.from(content)
    await handle.writeFile(bytes)
    await handle.truncate(bytes.length)
  } finally {
    await handle.close()
  }
}
