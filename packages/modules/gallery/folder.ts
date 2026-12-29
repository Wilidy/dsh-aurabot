import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hasFullAccess, permits, type Feature } from '../../../src/core/config/permissions.ts'
import { chatFileRoots, workspaceDirOf } from '../../../src/core/config/workspace.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { defineTool, str } from '../../../src/tools/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { attachmentBytes } from '../chat-tools/attachments.ts'
import { taskDirectory } from '../chat-tools/workspace.ts'
import { type createGalleryStore, type GalleryItem, safeFilename } from './store.ts'

type Store = ReturnType<typeof createGalleryStore>
const missing = '原件不存在，或文件已被移动'
const denied = '当前会话没有此文件操作权限'
const inside = (base: string, file: string) => {
  const part = relative(base, file)
  return !!part && !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

export function folderLimit(ctx: PluginContext) {
  const max = Math.max(1, Math.min(50, Number(ctx.config?.maxFileSizeMb) || 15))
  return Math.min(max * 1048576, fileLimitBytes(ctx.root.config))
}

export function downloadName(row: GalleryItem) {
  return safeFilename(row.filename || row.name + extname(row.file))
}

async function readChecked(file: string, limit: number) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1) throw Error('只能读取普通文件，不能使用链接')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || info.dev !== stat.dev || info.ino !== stat.ino)
      throw Error('文件已发生变化，请重新选择')
    if (!stat.size || stat.size > limit) throw Error('文件为空或超过大小限制')
    const data = Buffer.allocUnsafe(stat.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw Error('文件读取不完整，请稍后重试')
      offset += bytesRead
    }
    return data
  } finally {
    await handle.close()
  }
}

export async function readOriginal(store: Store, id: string, limit: number) {
  const found = store.get(id, true)
  if (!found) throw Error(missing)
  const data = await readChecked(found.absPath, limit)
  if (createHash('sha256').update(data).digest('hex') !== found.item.sha256)
    throw Error('原件内容已改变，请核对备份')
  return { data, item: found.item }
}

export async function workspaceFile(cfg, path: string, limit: number) {
  if (!path || isAbsolute(path) || /[:\0]/.test(path) || path.split(/[\\/]/).includes('..'))
    throw Error('请使用工作区内的相对路径')
  for (const root of chatFileRoots(cfg)) {
    try {
      const base = await realpath(root)
      const file = resolve(base, path)
      if (!inside(base, file) || relative(file, await realpath(file)))
        throw Error('文件必须位于当前工作区，不能使用链接')
      return await readChecked(file, limit)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  throw Error('当前工作区没有这个文件')
}

export async function checkout(cfg, store: Store, id: string, limit: number, scope?: { target: any; user: string }) {
  const { data, item } = await readOriginal(store, id, limit)
  const dir = await taskDirectory(cfg, 'outputs', scope)
  const file = join(dir, downloadName(item))
  const base = await realpath(workspaceDirOf(cfg))
  const archive = await realpath(store.root)
  if (!inside(base, file) || inside(archive, file)) throw Error('工作目录与原件存储位置冲突')
  await writeFile(file, data, { flag: 'wx', mode: 0o600 })
  return { file, name: basename(file), path: relative(base, file).split(sep).join('/') }
}

function errorMessage(error: unknown) {
  if (error instanceof Error && !('code' in error)) return error.message
  return '文件操作失败，请检查文件是否存在、大小和访问权限'
}

export function registerFolderRoutes(ctx: PluginContext, gallery: (req: any) => { store: Store; q: Record<string, string> }) {
  const panel = { access: 'panel' as const }
  ctx.server?.get?.('/gallery/download', async (req, res) => {
    const { store, q } = gallery(req)
    try {
      const { data, item } = await readOriginal(store, q.id, 50 * 1048576)
      res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(downloadName(item)))
      res.setHeader('Cache-Control', 'private, no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      return ctx.server.send(res, 200, data, 'application/octet-stream')
    } catch (error) {
      return ctx.server.send(res, 404, errorMessage(error), 'text/plain')
    }
  }, panel)
  ctx.server?.post?.('/gallery/upload', async req => {
    const { store, q } = gallery(req)
    if (!/^application\/octet-stream(?:;|$)/i.test(req.headers?.['content-type'] || ''))
      return { ok: false, message: '请上传二进制文件' }
    try {
      const buffer = await ctx.server.raw(req, folderLimit(ctx))
      const result = await store.archive({
        buffer, filename: q.name, category: q.category, previous: q.previous, source: 'panel',
      })
      return { ok: true, id: result.item.id, deduplicated: result.deduplicated }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }, panel)
  ctx.server?.post?.('/gallery/checkout', async req => {
    const { store, q } = gallery(req)
    try {
      const result = await checkout(ctx.root.config, store, q.id, folderLimit(ctx))
      return { ok: true, path: result.path }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }, panel)
}

export function folderTools(ctx: PluginContext, where, storeFor: () => Store) {
  const { chat, target, session } = where
  const user = session?.userId
  const bot = ctx.bots.get(target.botId, target.platform)
  const self = bot?.selfId
  const authority = () => Number(session?.authority || 0)
  const can = (feature: Feature) => ctx.root.config.files?.folderEnabled !== false &&
    hasFullAccess(authority()) && permits(ctx.root.config, authority(), feature)
  const current = (feature: Feature) => can(feature) && session?.userId === user && user &&
    self && bot.status === 'online' && bot.selfId === self && ctx.bots.get(target.botId, target.platform) === bot
  const safe = (feature: Feature, run: (args: any) => Promise<any>) => async args => {
    try {
      if (!current(feature)) throw Error(denied)
      return await run(args)
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }
  const tools = []
  if (can('localRead')) tools.push(defineTool({
    name: 'folder_archive',
    description: '管理员或主人明确要求长期保存文件时使用。按用途分类，可收录本聊天收到的附件或工作区文件。编辑后用 previous 关联原件，另存为新版本，不覆盖原件。',
    properties: {
      category: str('简短的用途分类，如合同、旅行照片、项目资料'),
      attachment: str('本聊天半小时内收到的文件名，与 path 二选一'),
      path: str('工作区内的相对路径，与 attachment 二选一'),
      previous: str('可选，上一版本的文件 ID'),
      note: str('可选，内容或版本说明'),
    },
    required: ['category'],
    execute: safe('localRead', async ({ category, path, attachment, previous, note }) => {
      if (Boolean(path) === Boolean(attachment)) throw Error('请选择一个工作区文件或当前会话附件')
      const limit = folderLimit(ctx)
      const store = storeFor()
      const cfg = ctx.root.config
      let buffer: Buffer
      if (path) buffer = await workspaceFile(cfg, path, limit)
      else {
        if (!current('attachments')) throw Error(denied)
        const item = ctx.chat.recentFiles(chat.chatId).findLast(row =>
          !row.kind && row.name === attachment && Date.now() - Number(row.at) < 30 * 60 * 1000)
        if (!item) throw Error('当前会话没有该附件')
        buffer = await attachmentBytes(ctx, bot, chat, item, limit)
      }
      if (!current('localRead') || (attachment && !current('attachments')) ||
          workspaceDirOf(cfg) !== workspaceDirOf(ctx.root.config)) throw Error(denied)
      if (!buffer || buffer.length > folderLimit(ctx)) throw Error('文件缺失或超过大小限制')
      const result = await store.archive({
        buffer, category, previous, note, filename: attachment || path,
        source: attachment ? 'attachment' : 'workspace', addedBy: user, chatId: chat.chatId,
      })
      return { ok: true, id: result.item.id, message: (result.deduplicated ? '已有相同文件，保留原件' : '已收录') +
        ' · ' + result.item.category + '/' + result.item.name }
    }),
  }))
  if (can('localWrite') && can('localRead')) tools.push(defineTool({
    name: 'folder_checkout',
    description: '在工作区创建可编辑的副本。只编辑返回的相对路径，改完用 folder_archive 另存新版本，不要公开本机路径。',
    properties: { id: str('gallery_list 返回的文件 ID') },
    required: ['id'],
    execute: safe('localWrite', async ({ id }) => {
      if (!current('localRead')) throw Error(denied)
      const result = await checkout(ctx.root.config, storeFor(), id, folderLimit(ctx), { target, user })
      if (!current('localWrite') || !current('localRead')) {
        await rm(result.file, { force: true })
        throw Error(denied)
      }
      return { ok: true, previous: id, path: result.path, message: '可编辑副本已存入工作区' }
    }),
  }))
  if (can('localSend') && ctx.root.config.files?.enabled && bot?.supports?.('file', target.type)) tools.push(defineTool({
    name: 'folder_send',
    description: '管理员或主人指定发送时，按 ID 将机器人的文件夹中的原件作为文件发送至当前聊天。',
    properties: { id: str('gallery_list 返回的文件 ID') },
    required: ['id'],
    execute: safe('localSend', async ({ id }) => {
      const result = await checkout(ctx.root.config, storeFor(), id, folderLimit(ctx), { target, user })
      try {
        if (!current('localSend') || !ctx.root.config.files?.enabled) throw Error(denied)
        const sent = await ctx.chat.sendFile(chat.chatId, result.file, result.name)
        return { ok: !!sent, message: sent ? '文件已发送' : '文件未送达' }
      } finally {
        await rm(result.file, { force: true })
      }
    }),
  }))
  return tools
}
