import { acknowledged, withSendTarget } from '../../../src/core/bot/send-events.ts'
import { h } from '../../../src/core/message/element/element.ts'
import { isHostOwner } from '../../../src/core/runtime/host-owner.ts'
import type { FeedMessage } from '../../../src/types/core/feed-message.ts'
import type { createHttp } from '../http.ts'
import type { ResolveBot } from './feed-media.ts'
import { clean, preview } from './feed-preview.ts'

const limit = 5 * 1024 * 1024

export function composeGroupMessage(text: unknown, files: unknown) {
  if (typeof text !== 'string' || text.length > 8000 || !Array.isArray(files) || files.length > 5)
    throw Error('消息过长或附件过多')
  const elements = text.trim() ? [h.text(text)] : []
  let size = 0
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || typeof file.data !== 'string') throw Error('附件格式不正确')
    const name = file.name.trim()
    if (!name || name.length > 255 || /[\/\\:\x00-\x1f]/.test(name) || /^\.+$/.test(name)) throw Error('附件名称无效')
    const prefix = /^data:([\w.+-]+\/[\w.+-]+)?;base64,/i.exec(file.data)
    if (!prefix) throw Error('请从本地选择附件')
    const data = file.data.slice(prefix[0].length)
    if (!data || data.length % 4 || /[^a-z0-9+/=]/i.test(data) || Buffer.from(data, 'base64').toString('base64') !== data)
      throw Error('附件内容无效')
    size += Buffer.byteLength(data, 'base64')
    if (size > limit) throw Error('附件合计不能超过 5 MB')
    const mime = prefix[1]?.toLowerCase() || 'application/octet-stream'
    const kind = /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime) ? 'image'
      : mime.startsWith('audio/') ? 'voice' : mime.startsWith('video/') ? 'video' : 'file'
    elements.push(h(kind, { url: 'data:' + mime + ';base64,' + data, name, mime }))
  }
  if (!elements.length) throw Error('请输入消息或添加附件')
  return elements
}

export function registerFeedActions(http: ReturnType<typeof createHttp>, ctx,
  locate: (epoch: string, seq: number) => FeedMessage | undefined, resolve: ResolveBot) {
  const denied = res => {
    res.statusCode = 403
    return { ok: false, message: '仅 DSH 所有者可操作消息' }
  }
  function account(row: FeedMessage) {
    const bot = resolve(row.botId, row.platform)
    if (bot?.status === 'online' && bot.id === row.botId && bot.platform === row.platform && bot.selfId === row.selfId)
      return bot
  }

  http.route('/panel/messages/send', async (req, res) => {
    if (!isHostOwner(ctx, req)) return denied(res)
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    let body
    try {
      body = JSON.parse((await http.readRaw(req, 7 * 1024 * 1024)).toString('utf8'))
    } catch {
      return { ok: false, message: '请求无效或附件过大' }
    }
    const row = locate(body?.epoch, body?.seq)
    if (!row || row.type !== 'group' || row.room !== body.room || !row.room || row.room.includes('***') || row.room.endsWith('…'))
      return { ok: false, message: '群聊已变更或过期，请刷新后重新选择' }
    const bot = account(row)
    if (!bot) return { ok: false, message: '机器人已离线或已切换账号' }
    let content
    try {
      content = composeGroupMessage(body.text, body.files ?? [])
    } catch (error) {
      return { ok: false, message: error.message }
    }
    const target = { platform: row.platform, botId: row.botId, type: row.type, id: row.room } as const
    if (!isHostOwner(ctx, req)) return denied(res)
    try {
      const result = await withSendTarget(bot, target, () =>
        bot.sendMessage(row.room, content, { signal: AbortSignal.timeout(60000) }))
      const accepted = Array.isArray(result) ? result.length > 0 && result.every(acknowledged) : acknowledged(result)
      return accepted ? { ok: true } : { ok: false, message: '发送未完成，请检查群聊权限和机器人状态' }
    } catch {
      return { ok: false, message: '未确认发送成功，请先核对群内消息和适配器日志' }
    }
  })

  http.route('/panel/messages/detail', async (req, res) => {
    if (!isHostOwner(ctx, req)) return denied(res)
    const { epoch, seq, index } = http.query(req)
    const row = locate(epoch, Number(seq))
    const part = row?.parts?.[Number(index)]
    const bot = row && account(row)
    if (!bot || !part || typeof part === 'string' || !part.id) return { ok: false }
    try {
      if (part.kind === 'quote') {
        const message = await bot.getMessage(row.room, part.id)
        if (!message || message.channelId !== row.room || message.id !== part.id ||
          message.channelType && message.channelType !== row.type) return { ok: false }
        if (!isHostOwner(ctx, req) || account(row) !== bot) return { ok: false }
        return { ok: true, name: clean(message.userName || message.userId),
          text: preview(message, row.platform).text.slice(0, 240) }
      }
      if (part.kind === 'at' && part.id !== 'all') {
        const user = await bot.getUser(part.id)
        if (user.id !== part.id || !isHostOwner(ctx, req) || account(row) !== bot) return { ok: false }
        return { ok: true, name: clean(user.nick || user.name || part.name) }
      }
    } catch {}
    return { ok: false }
  })
}
