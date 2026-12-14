import { randomBytes } from 'node:crypto'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { lstat, open, realpath } from 'node:fs/promises'
import { h } from 'aurabot'
import { accountOwners, isOwnerOf, isSandboxAccount } from '../../../src/core/config/owners.ts'
import { permits, type FileGrant } from '../../../src/core/config/permissions.ts'
import { workspaceDirOf } from '../../../src/core/config/workspace.ts'

type Operation = 'localRead' | 'localSend' | 'localWrite'
const labels = {
  localRead: '导入工作区并在申请人私聊中读取',
  localSend: '将文件私发给申请人',
  localWrite: '替换文本原件',
}
type Request = {
  owner: string
  bot: any
  file: string
  valid: () => boolean
  finish: (ok: boolean) => void
}

function within(dir: string, file: string) {
  if (!isAbsolute(dir) || /^(?:\\\\|\/\/)/.test(dir) || dirname(resolve(dir)) === resolve(dir))
    return false
  const part = relative(dir, file)
  return !!part && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)
}

export async function checkedSource(file: string) {
  const source = await realpath(file)
  const info = await lstat(source)
  if (relative(resolve(file), source) || !info.isFile() || info.nlink !== 1)
    throw Error('仅允许读取真实目录中的普通文件，不能通过链接访问')
  return source
}

export function createFileReview(ctx) {
  const pending = new Map<string, Request>()
  const ownerOf = (target) =>
    isSandboxAccount(target.platform, target.botId)
      ? 'admin'
      : accountOwners(ctx.root.config, target.platform, target.botId).find(
          (row) => (row.role ?? 5) === 5,
        )?.userId
  ctx.on?.('dispose', () => {
    for (const row of pending.values()) row.finish(false)
  })
  ctx.middleware?.(async (input, next) => {
    const match = /^(同意|拒绝)文件\s+([0-9a-f]{12})(?:\s+(.+))?$/i.exec(input.content.trim())
    if (!match) return next()
    const row = pending.get(match[2].toLowerCase())
    if (
      !row ||
      input.authority !== 5 ||
      input.target.type !== 'private' ||
      input.target.id !== row.owner ||
      input.userId !== row.owner ||
      input.bot.selfId !== row.bot.selfId ||
      input.target.platform !== row.bot.platform ||
      input.target.botId !== row.bot.id ||
      ctx.bots.get(row.bot.id, row.bot.platform) !== row.bot ||
      ownerOf(input.target) !== row.owner
    ) {
      // Even stale receipts must not be interpreted as a new instruction to the owner agent.
      if (input.authority === 5 && input.target.type === 'private') {
        await input.send('没有匹配的文件申请，未执行。')
        return true
      }
      return next()
    }
    const ok = match[1] === '同意' && match[3] === row.file && row.valid()
    row.finish(ok)
    await input.send(ok ? '已批准本次文件操作。' : '文件申请已拒绝或失效。')
    return true
  })

  return async function review(
    { bot, target, session },
    operation: Operation,
    file: unknown,
    content?: string,
  ) {
    const cfg = ctx.root.config
    const owner = ownerOf(target)
    const user = session.userId
    const self = bot.selfId
    const rank = session.authority
    const seconds = cfg.approvalTimeoutSec || 300
    const expires = Date.now() + seconds * 1000
    let grant: FileGrant | undefined
    const matches = (entry: FileGrant) =>
      entry.platform === target.platform &&
      entry.botId === target.botId &&
      entry.userId === user &&
      (operation === 'localRead' || (operation === 'localSend' && entry.send))
    const valid = () => {
      const live = ctx.root.config
      return (
        Date.now() < expires &&
        session.platformTurn &&
        user &&
        session.userId === user &&
        session.authority === rank &&
        permits(live, rank, operation) &&
        live.files?.enabled &&
        workspaceDirOf(cfg) === workspaceDirOf(live) &&
        bot.selfId === self &&
        self &&
        bot.status === 'online' &&
        ctx.bots.get(target.botId, target.platform) === bot &&
        (rank === 5
          ? isOwnerOf(live, user, target.platform, target.botId)
          : owner &&
            ownerOf(target) === owner &&
            user !== owner &&
            (grant
              ? live.delegatedFiles?.some(
                  (entry) => matches(entry) && entry.directory === grant.directory,
                )
              : live.approvalViaChat !== false))
      )
    }
    if (
      typeof file !== 'string' ||
      !isAbsolute(file) ||
      file.length > 1024 ||
      /^(?:\\\\|\/\/)|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(file)
    )
      return
    if (rank === 4) {
      if (operation === 'localRead' && target.type !== 'private') return
      grant = cfg.delegatedFiles?.find((entry) => matches(entry) && within(entry.directory, file))
    }
    if (!valid()) return
    if (rank === 5) return valid
    if (grant) {
      try {
        if (within(await realpath(grant.directory), await checkedSource(file)) && valid())
          return valid
      } catch {}
      return
    }
    if (!ctx.middleware || pending.size >= 24) return
    for (const row of pending.values()) if (row.bot === bot && row.valid()) return
    const code = randomBytes(6).toString('hex')
    const note = [
      '文件审批（仅本次）',
      '申请账号 ' + user + '，来源 ' + target.type + ' ' + target.id,
      labels[operation],
      '文件名 ' + JSON.stringify(basename(file)),
      ...(operation === 'localWrite' ? ['替换为以下完整内容', JSON.stringify(content)] : []),
      seconds +
        ' 秒内私聊回复「同意文件 ' +
        code +
        ' 完整绝对路径」或「拒绝文件 ' +
        code +
        '」。为避免泄露目录，请自行填写你确认的完整路径，路径不符将拒绝。',
    ].join('\n')
    const approved = await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        pending.delete(code)
        resolve(ok)
      }
      const timer = setTimeout(() => finish(false), seconds * 1000)
      timer.unref()
      pending.set(code, { owner, bot, file, valid, finish })
      Promise.resolve()
        .then(() => bot.sendPrivateMessage(owner, h.text(note)))
        .catch(() => finish(false))
    })
    return approved && valid() ? valid : undefined
  }
}

// No creation, script editing, path indirection or shell fallback for delegated edits.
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
