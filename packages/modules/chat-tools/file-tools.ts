import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { importWorkspaceFile } from './import-file.ts'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { editText } from './local-review.ts'
import { permits } from '../../../src/core/config/permissions.ts'
import { roomOf as parseRoom } from '../../../src/core/bot/room.ts'
import { defineTool, str } from '../../../src/tools/index.ts'
import { readChatFile } from './file.ts'

export function fileTools({
  ctx, hub, chat, bot, session, target, maySend, mayReadFile, mayUseLocal, delegated,
  review, reviewInput, denied, allowedRoom, roomOf,
}) {
  const tools = []
  if (mayReadFile()) tools.push(
    defineTool({
      name: 'read_file',
      description: '读取当前聊天收到的文本文件或 JPG/PNG 图片文件；不填 name 读最新文件。',
      properties: { name: str('可选：文件名，不填就读最新的') },
      required: [],
      render: (_args, value) => {
        const v: any = value
        const text = { type: 'text', text: (v.ok ? '' : '✗ ') + v.message }
        return v.ok && v.image?.attachment ? [text, v.image] : [text]
      },
      execute: async ({ name }) => {
        if (!mayReadFile())
          return { ok: false, message: '当前会话没有读取附件的权限' }
        const list = hub.recentFiles(chat.chatId).filter((f) => !f.kind &&
          (maySend() || (session?.userId && f.userId === session.userId)))
        if (!list.length)
          return { ok: false, message: '这个聊天最近没收到文件（重启后记录会清空）' }
        const want = String(name || '').trim()
        const file = want
          ? list.findLast((f) => f.name === want) || list.findLast((f) => f.name.includes(want))
          : list.at(-1)
        if (!file)
          return {
            ok: false,
            message: `没找到「${want}」，最近的文件有：${list.map((f) => f.name).join('、')}`,
          }
        return readChatFile({
          bot,
          chat,
          file,
          dsh: ctx.harness,
          maxBytes: fileLimitBytes(ctx.root.config),
          canPreview: () => true,
        })
      },
    }),
  )
  if (mayUseLocal() && (!delegated() || target.type === 'private'))
    tools.push(
      defineTool({
        name: 'import_workspace_file',
        description:
          '把本机文件复制到工作区。管理员仅在私聊中可申请导入并查看小型文本，受托目录外须主人审批。仅需发送时直接用 send_file。',
        properties: { file: str('要导入的源文件绝对路径') },
        required: ['file'],
        execute: async ({ file }) => {
          if (!mayUseLocal()) return denied
          const valid = await review(reviewInput, 'localRead', file)
          if (!valid?.() || !mayUseLocal()) return denied
          const path = await importWorkspaceFile(
            ctx.root.config,
            file,
            { target, user: session.userId },
            delegated() ? valid : undefined,
          )
          if (!valid()) return denied
          if (delegated()) {
            const preview =
              /\.(txt|md|csv)$/i.test(path) && (await stat(path)).size <= 32768
                ? await readFile(path, 'utf8')
                : undefined
            return valid() ? { ok: true, message: '已导入副本。', preview } : denied
          }
          return { ok: true, path, message: '工作区副本：' + path }
        },
      }),
    )

  if (mayUseLocal())
    tools.push(
      defineTool({
        name: 'edit_local_text',
        description:
          '仅在明确要求覆盖已有 txt 或 md 文本原件时使用。管理员须主人逐次核对完整内容。生成新文件用 workspace_output。',
        properties: {
          file: str('现有文本的绝对路径'),
          content: str('替换后的完整文本，最多 1500 字'),
        },
        required: ['file', 'content'],
        execute: async ({ file, content }) => {
          if (
            !mayUseLocal() ||
            typeof file !== 'string' ||
            !/\.(txt|md)$/i.test(file) ||
            typeof content !== 'string' ||
            !content.trim() ||
            content.length > 1500 ||
            /[\u202a-\u202e\u2066-\u2069]/.test(content)
          )
            return { ok: false, message: '仅支持已有 txt、md 文件和 1～1500 字文本' }
          const valid = await review(reviewInput, 'localWrite', file, content)
          if (!valid?.() || !mayUseLocal()) return denied
          await editText(file, content, valid)
          return { ok: true, message: '文本原件已更新。' }
        },
      }),
    )
  if (
    (maySend() || delegated()) &&
    ctx.root.config.files?.enabled &&
    [target.type, 'private', 'group'].some(
      (type) => bot.supports?.('file', type) || bot.supports?.('image', type),
    )
  )
    tools.push(
      defineTool({
        name: 'send_file',
        description:
          '主人可发送允许目录中的文件到当前聊天或白名单目标。管理员只能私发给本人，不能指定目标，未预授权时须主人审批。',
        properties: {
          file: str('允许目录内的文件绝对路径'),
          name: str('可选：展示文件名'),
          target: str('可选：private:用户ID 或 group:群ID，默认当前聊天'),
        },
        required: ['file'],
        execute: async ({ file, name, target: to }) => {
          const cfg = ctx.root.config
          if (!cfg.files?.enabled || (!maySend() && (to || !delegated())))
            return { ok: false, message: '当前请求无权发送该文件。' }
          if (delegated()) {
            if (!bot.supports?.('file', 'private'))
              return { ok: false, message: '当前平台不支持私聊发文件' }
            const user = session.userId
            const valid = await review(reviewInput, 'localSend', file)
            if (!valid?.() || !delegated()) return denied
            const path = await importWorkspaceFile(
              ctx.root.config,
              file,
              { target, user },
              valid,
            )
            if (!valid() || !delegated()) return denied
            return (await hub.sendFile(roomOf('private', user), path, basename(String(file))))
              ? { ok: true, message: '已私发给申请人。' }
              : { ok: false, message: '未能私发文件。' }
          }
          if (!permits(cfg, 5, 'localSend')) return denied
          let chatId = chat.chatId
          const t = String(to || '').trim()
          if (t) {
            chatId = allowedRoom(cfg, t)
            if (!chatId) return { ok: false, message: '不在白名单里，不能发' }
          }
          const abs = String(file || '')
          const label = String(name || '').trim() || abs.split(/[\\/]/).pop()
          const image = /\.(png|jpe?g|gif|webp|bmp)$/i.test(abs)
          const type = parseRoom(chatId)?.kind ?? target.type
          const account = ctx.bots.get(target.botId, target.platform)
          if (!account || account.status !== 'online')
            return { ok: false, message: '接收账号未连接。' }
          if (!account.supports(image ? 'image' : 'file', type))
            return {
              ok: false,
              message: image ? '目标会话不支持发送图片。' : '目标会话不支持发送文件。',
            }
          if (image) {
            try {
              hub.checkSendableFile(cfg, abs)
            } catch (error) {
              return { ok: false, message: error.message }
            }
            try {
              const img = await hub.sendImage(chatId, abs, undefined, undefined, {
                strict: true,
              })
              if (img) return { ok: true, message: `图片发出去了：${label}` }
            } catch (error) {
              return { ok: false, message: error.message }
            }
          }
          const r = await hub.sendFile(chatId, abs, name ? String(name) : '')
          if (!r) return { ok: false, message: !cfg.enabled ? '总开关关着，没发' : '没发出去' }
          return { ok: true, message: `文件发出去了：${label}` }
        },
      }),
    )
  return tools
}
