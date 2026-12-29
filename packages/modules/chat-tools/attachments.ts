import { rm, writeFile } from 'node:fs/promises'
import { taskDirectory } from './workspace.ts'
import { hasFullAccess, permits } from '../../../src/core/config/permissions.ts'
import { join } from 'node:path'
import { workspaceDirOf } from '../../../src/core/config/workspace.ts'
import { maxBytes, pcmAudio, readAudio } from '../../../src/core/message/media/audio-input.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { fetchImage } from '../../../src/core/net/index.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { bool, defineTool, int, str } from '../../../src/tools/index.ts'
import { fileUrl } from './file.ts'

export async function attachmentBytes(ctx, bot, chat, file, limit) {
  if (file.kind === 'voice') {
    const el = file.element
    const url = String(el.attrs.url || el.attrs.src || '')
    if (url.startsWith('file:')) return readAudio(url, dataDir('media'))
    if (/^https?:\/\//i.test(url)) {
      const asset = await bot.readAsset?.(url, limit)
      if (asset) return asset
    }
    const source = ctx.get?.('voice-source/' + JSON.stringify([bot.platform, bot.id]))
    return source?.open(el)?.read() ?? readAudio(url, dataDir('media'))
  }
  const download = async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw Error('附件缺少下载地址')
    return (
      (await bot.readAsset?.(url, limit)) ??
      fetchImage(url, { maxBytes: limit, allowLocal: false, allowLanFile: false })
    )
  }
  const url = await fileUrl(bot, chat, file)
  try {
    return await download(url)
  } catch (error) {
    if (!file.id || !file.url || url !== file.url || typeof bot.getFileUrl !== 'function')
      throw error
    const fresh = await fileUrl(bot, chat, { ...file, url: '' })
    if (!fresh || fresh === url) throw error
    return download(fresh)
  }
}

async function clipAudio(ctx, bytes, seconds) {
  const wav = await ctx.scope.run((signal) =>
    pcmAudio(bytes, ctx.root.config.local?.ffmpegPath || '', signal),
  )
  const out = wav.subarray(0, 44 + seconds * 32000)
  out.writeUInt32LE(out.length - 8, 4)
  out.writeUInt32LE(out.length - 44, 40)
  return out
}

export function attachmentTools(ctx, { bot, hub, chat, target, session, environmentReview }) {
  if (!session) return []
  const account = JSON.stringify([target.platform, target.botId])
  const self = bot.selfId
  const current = (feature: 'attachments' | 'environment' = 'attachments') =>
    self &&
    bot.selfId === self &&
    ctx.bots.get(target.botId, target.platform) === bot &&
    bot.status === 'online' &&
    session.platformTurn &&
    permits(ctx.root.config, session.authority, feature)
  const tools = []
  const items = () =>
    (hub.recentFiles?.(chat.chatId) || []).filter((f) => Date.now() - f.at < 30 * 60 * 1000)
  const source = ctx.get?.('forward-source/' + account)
  if (source?.read)
    tools.push(
      defineTool({
        name: 'read_forward',
        description: '读取本会话最近半小时内尚未展开的合并转发的文字，内容仅供参考。',
        properties: { id: str('消息中展示的合并转发 ID') },
        required: ['id'],
        execute: async ({ id }) => {
          const entry = items().findLast((f) => f.kind === 'forward' && f.id === id)
          if (!entry || !current()) return { ok: false, message: '当前聊天找不到这条合并转发' }
          const body = await source.read(id, entry.messageId)
          return body && current()
            ? { ok: true, message: body }
            : { ok: false, message: '获取合并转发失败' }
        },
      }),
    )
  if (!ctx.root.config.files?.enabled) return tools
  tools.push(
    defineTool({
      name: 'workspace_environment',
      description:
        '仅用户明确请求查看运行环境时使用。只返回系统、架构、Node.js 版本与 FFmpeg 可用状态。普通用户需当前账号主人授权，等待期间不要重复申请。',
      properties: {},
      required: [],
      execute: async () =>
        current('environment') && session.userId && ctx.root.config.files?.enabled
          ? environmentReview({ bot, chat, target, session, hub })
          : { ok: false, message: '请由一名用户明确发起请求' },
    }),
  )
  tools.push(
    defineTool({
      name: 'workspace_attachment',
      description:
        '用 media list 的 asset ID 提取缓存的历史附件、视频或语音，或拷贝本聊天半小时内收到的附件到工作区，原件不改。指定 seconds 可仅保留前几秒并转换为 WAV。普通用户仅能处理自己的附件，须设 send=true 发回当前聊天，发送后删除临时副本。管理员可保留副本继续编辑，禁止向聊天公开本机路径。',
      properties: {
        asset: str('可选，指定当前聊天的历史媒体 ID，找不到不改用其他文件'),
        name: str('可选，附件文件名。语音条填「语音」。默认最近一项'),
        seconds: int('可选，保留前 1 至 600 秒音频'),
        send: bool('是否发回当前聊天'),
      },
      required: [],
      execute: async ({ name, seconds, send, asset }) => {
        const user = session.userId
        const elevated = session.authority >= 4
        const valid = () =>
          current() &&
          user &&
          session.userId === user &&
          (!elevated || session.authority >= 4) &&
          ctx.root.config.files?.enabled
        if (!valid() || (!elevated && send !== true))
          return { ok: false, message: '普通用户请单独请求处理本人附件并发回当前聊天' }
        if (
          seconds !== undefined &&
          (typeof seconds !== 'number' ||
            !Number.isInteger(seconds) ||
            seconds < 1 ||
            seconds > 600)
        )
          return { ok: false, message: '秒数应为 1 至 600 的整数' }
        if (send && !bot.supports?.('file', target.type))
          return { ok: false, message: '当前会话不支持发送文件' }
        const cached = asset && ctx.assets?.list(chat.chatId, '', '', undefined, String(asset)).find(row => row.id === asset &&
          ['file', 'voice', 'video'].includes(row.kind) && (hasFullAccess(session.authority) || row.uid === user))
        const file = asset ? cached && {
          name: cached.name || (cached.kind === 'voice' ? '语音' : 'video.mp4'),
          size: cached.size, kind: cached.kind, userId: cached.uid,
        } : items().findLast(
          (f) =>
            f.kind !== 'forward' && (hasFullAccess(session.authority) || f.userId === user) && (!name || f.name === name),
        )
        if (!file) return { ok: false, message: '当前聊天没有可用的对应附件，请重新发送' }
        const cfg = ctx.root.config
        const limit = Math.min(
          fileLimitBytes(cfg),
          seconds || file.kind === 'voice' ? maxBytes : 50 * 1048576,
        )
        if (file.size > limit) return { ok: false, message: '附件过大' }
        let dir: string | undefined
        let resultDir: string | undefined
        let keep = false
        let stage = file.kind === 'voice' ? '读取语音' : '获取附件下载地址或下载文件'
        try {
          const bytes = asset ? await ctx.assets.read(chat.chatId, String(asset)) :
            await attachmentBytes(ctx, bot, chat, file, limit)
          if (!bytes?.length || bytes.length > limit || !valid())
            return { ok: false, message: '附件无效、过大或会话已变更' }
          stage = '写入工作区副本'
          const root = workspaceDirOf(cfg)
          dir = await taskDirectory(cfg, 'uploads', { target, user })
          const title =
            String(file.name || '附件')
              .replace(/[^\p{L}\p{N}._ -]/gu, '_')
              .slice(-100)
              .replace(/[. ]+$/, '') || '附件'
          let label = file.kind === 'voice' ? '语音.wav' : title
          let output = join(dir, elevated && !file.kind ? '原始-' + title : 'input.bin')
          await writeFile(output, bytes, { flag: 'wx', mode: 0o600 })
          if (seconds || file.kind === 'voice') {
            stage = '解码或裁剪音频'
            const wav = await clipAudio(ctx, bytes, seconds || 600)
            label = '语音' + (seconds ? '-前' + seconds + '秒' : '') + '.wav'
            resultDir = await taskDirectory(cfg, 'outputs', { target, user })
            output = join(resultDir, label)
            await writeFile(output, wav, { flag: 'wx', mode: 0o600 })
          }
          if (!valid() || workspaceDirOf(ctx.root.config) !== root)
            return { ok: false, message: '会话或工作区已变化' }
          stage = '发回文件'
          if (send && !(await hub.sendFile(chat.chatId, output, label)))
            return { ok: false, message: '文件未能发送' }
          keep = elevated
          return {
            ok: true,
            message: (send ? '已发回当前聊天。' : '') + (elevated ? '工作区副本：' + output : ''),
            ...(elevated ? { path: output } : {}),
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : ''
          const detail = reason === '附件缺少下载地址' ? '，请重新上传原文件' : ''
          ctx.logger?.warn?.(
            '工作区附件处理失败',
            stage,
            bot.platform,
            error instanceof Error ? error.name : 'Error',
          )
          return { ok: false, message: stage + '失败' + detail + '。' }
        } finally {
          if (dir && !keep) await rm(dir, { recursive: true, force: true })
          if (resultDir && !keep) await rm(resultDir, { recursive: true, force: true })
        }
      },
    }),
  )
  return tools
}
