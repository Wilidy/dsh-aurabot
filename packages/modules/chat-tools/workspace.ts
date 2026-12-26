import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { workspaceWriteDir } from '../../../src/core/runtime/workspace-scope.ts'
import { workspaceDirOf } from '../../../src/core/config/workspace.ts'
import { permits } from '../../../src/core/config/permissions.ts'
import { defineTool, str } from '../../../src/tools/index.ts'

type Bucket = 'uploads' | 'imports' | 'outputs'

export async function taskBucket(cfg, bucket: Bucket, scope?: { target: any; user: string }) {
  const root = workspaceWriteDir(cfg)
  await mkdir(root, { recursive: true })
  const base = await realpath(root)
  const parts: string[] = [bucket]
  if (scope) {
    const { platform, botId, type, id } = scope.target
    parts.push(
      createHash('sha256')
        .update(JSON.stringify([platform, botId, type, id, scope.user]))
        .digest('hex')
        .slice(0, 24),
    )
  }
  let dir = base
  for (const part of parts) {
    dir = join(dir, part)
    await mkdir(dir, { recursive: true })
    const diff = relative(dir, await realpath(dir))
    if (diff) throw Error('工作区分类目录不能指向其他位置')
  }
  return dir
}

export async function taskDirectory(cfg, bucket: Bucket, scope?: { target: any; user: string }) {
  const dir = await taskBucket(cfg, bucket, scope)
  return mkdtemp(join(dir, new Date().toISOString().slice(0, 10) + '-'))
}

export function outputTool(ctx, { hub, bot, chat, target, session }) {
  return defineTool({
    name: 'workspace_output',
    description:
      '将本轮生成的文本、Markdown 或 CSV 新建为独立文件并发回当前聊天。不能读取或覆盖已有文件。',
    properties: { name: str('仅文件名，扩展名 txt、md 或 csv'), content: str('完整文本') },
    required: ['name', 'content'],
    execute: async ({ name, content }) => {
      const user = session.userId
      const cfg = ctx.root.config
      const self = bot.selfId
      const current = () =>
        user &&
        session.platformTurn &&
        session.userId === user &&
        permits(ctx.root.config, session.authority, 'outputs') &&
        ctx.root.config.files?.enabled &&
        bot.selfId === self &&
        bot.status === 'online' &&
        ctx.bots.get(target.botId, target.platform) === bot &&
        workspaceDirOf(cfg) === workspaceDirOf(ctx.root.config)
      if (!current() || !bot.supports?.('file', target.type))
        return { ok: false, message: '当前会话不能生成并发送文件' }
      if (
        typeof name !== 'string' ||
        !/^[\p{L}\p{N}_ -]{1,80}\.(?:txt|md|csv)$/iu.test(name) ||
        /^(con|prn|aux|nul|com\d|lpt\d) *\./i.test(name) ||
        typeof content !== 'string' ||
        Buffer.byteLength(content) > Math.min(1024 * 1024, cfg.files.maxMB * 1048576)
      )
        return { ok: false, message: '请使用简短文件名和不超过 1 MB 的文本' }
      const dir = await taskDirectory(cfg, 'outputs', { target, user })
      const path = join(dir, name)
      if (!current()) return { ok: false, message: '当前权限已变更' }
      await writeFile(path, content, { flag: 'wx', mode: 0o600 })
      return current() && (await hub.sendFile(chat.chatId, path, name))
        ? { ok: true, message: '新文件已发回当前聊天。' }
        : { ok: false, message: '文件未发送。' }
    },
  })
}
