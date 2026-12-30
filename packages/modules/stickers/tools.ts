import { imageToolBlock } from '../../../src/core/message/media/img.ts'
import { createPictureOrder, saveStickerTool } from './save.ts'
import {
  defineTool,
  int,
  str,
  toolResultSchema,
  type DefineToolOptions,
  type ToolContentBlock,
  type ToolArgs,
} from '../../../src/tools/index.ts'
import type { stickerLibraries } from './library.ts'

export function stickerTools(ctx, libraries: ReturnType<typeof stickerLibraries>) {
  const hub = ctx.chat
  const pickedRounds = new WeakSet<symbol>()
  const pictureOrder = createPictureOrder()
  ctx.tool(
    ({ chat, sessionId, target, session, actors }) => {
      if (!target || chat.kind === 'system') return []
      const bot = ctx.bots.get(target.botId, target.platform)
      if (!bot?.selfId || !libraries.live(bot, bot.selfId)) return []
      const self = bot.selfId

      function accountForCall() {
        const account = libraries.pick(target.botId, target.platform, self)
        if (!account || !libraries.live(account, self)) return
        const store = libraries.of(account)
        const connection = libraries.source(account)
        const currentAccount = () =>
          libraries.live(account, self) &&
          libraries.of(account) === store &&
          (!connection || connection.active())
        return { account, store, connection, currentAccount }
      }
      function accountTool(
        spec: Omit<DefineToolOptions, 'execute'> & {
          execute(args: ToolArgs, account: NonNullable<ReturnType<typeof accountForCall>>): unknown
        },
      ) {
        return defineTool({
          ...spec,
          execute(args) {
            const account = accountForCall()
            return account ? spec.execute(args, account) : { ok: false, message: '接收账号已改变' }
          },
        })
      }
      const current = chat.chatId
      const levelOf = (id: string) => ctx.services?.get('identity-directory')?.level({
        kind: 'user', id, platform: bot.platform, botId: bot.id,
      })
      const permitted = (min: number) => {
        if (session?.platformTurn === false) return false
        const ids = actors?.() ?? []
        if (ids.length > 1) return false
        if (ctx.turnFromOwner(sessionId)) return true
        const id = ids[0] || session?.userId
        return !!id && (!session?.userId || session.userId === id) &&
          session?.authority >= min && (levelOf(id) ?? session.authority) >= min
      }
      const tools = []
      if (
        ctx.root.config.stickers.enabled &&
        bot.supports('image', target.type) &&
        libraries.of(bot).available(1).length
      ) {
        tools.push(
          accountTool({
            name: 'send_sticker',
            description:
              '在当前聊天里单独发选中的表情。先查询本账号图库，按画面与当前角色选定 id。',
            properties: { id: str('list_stickers 返回的素材 ID') },
            required: ['id'],
            execute: async ({ id, name }, { account }) => {
              if (!id && !name) return { ok: false, message: '请先选一张表情' }
              if (!account.supports('image', target.type))
                return { ok: false, message: '目标会话不支持发送表情图片。' }
              const ok = await hub.sendSticker(current, id ? 'id:' + id : String(name))
              return ok
                ? { ok: true, message: '发了' }
                : { ok: false, message: '表情库里没找到合适的' }
            },
          }),
          accountTool({
            name: 'list_stickers',
            outputSchema: toolResultSchema({
              count: int('库内表情总数'),
              items: {
                type: 'array',
                description: '匹配的表情名和标签',
                items: {
                  type: 'object',
                  properties: {
                    id: str('精确发送 ID'),
                    description: str('画面描述'),
                    category: str('分类'),
                    subject: str('画面中的角色或主体'),
                    name: str('表情名'),
                    tags: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            }),
            description:
              '按角色、画面、分类或标签查询当前账号的图库。先选适合本轮角色的素材 ID，拿不准时用 sticker_detail 看图。',
            properties: {
              query: str('按角色、画面、分类或标签筛选'),
              offset: int('从最新匹配结果跳过几张，默认 0'),
            },
            execute: async ({ query, offset }, { store }) => {
              const items = store.available()
              const q = String(query || '').trim()
              const start = Math.max(0, Math.floor(Number(offset) || 0))
              const hit = (
                q
                  ? items.filter((i) =>
                      [i.name, i.description, i.subject, i.category, ...(i.tags || []), ...(i.roleAliases || [])].some(
                        (v) => v && v.includes(q),
                      ),
                    )
                  : items
              )
                .slice()
                .reverse()
                .slice(start, start + 60)
              const selected = hit.map((i) => ({
                ...(i.md5 && { id: i.md5 }),
                name: i.name,
                tags: i.tags || [],
                ...(i.description && { description: i.description }),
                ...(i.subject && { subject: i.subject }),
                ...(i.category && { category: i.category }),
              }))
              return {
                ok: true,
                count: items.length,
                items: selected,
                message:
                  selected
                    .map((i) =>
                      [i.id, i.name, i.description, i.subject, i.category, ...i.tags]
                        .filter(Boolean)
                        .join(' · '),
                    )
                    .join('\n') || '没有符合的表情',
              }
            },
          }),
          accountTool({
            name: 'sticker_detail',
            description: '核对候选的实际画面；GIF 展示按时间排序的关键帧，发送时仍为原动图。',
            properties: {
              id: str('当前账号图库中的素材 ID'),
              look: { type: 'boolean', description: '需要查看实际画面时设为 true' },
            },
            required: ['id'],
            render: (_args, value) => {
              const v = value as { message: string; image?: Record<string, any> }
              const blocks: ToolContentBlock[] = [{ type: 'text', text: v.message }]
              if (v.image?.attachment) blocks.push({ ...v.image, type: 'image' })
              return blocks
            },
            async execute({ id, look }, { store, currentAccount }) {
              const item = store.available().find((it) => it.md5 === id)
              if (!item) return { ok: false, message: '该素材已不存在' }
              const details =
                [item.name, item.description, item.subject, item.category, ...(item.tags || [])]
                  .filter(Boolean)
                  .join(' · ') || '这张表情尚未整理'
              if (look !== true) return { ok: true, message: details }
              const original = store.picture(item.md5)
              if (!original) return { ok: false, message: '该素材已不存在' }
              let preview
              try {
                preview = await store.preview(original.bytes)
              } catch (error) {
                return { ok: false, message: '无法查看画面：' + error.message }
              }
              const image = await imageToolBlock(ctx.harness, preview.bytes, {
                ffmpegPath: ctx.root.config.local?.ffmpegPath,
              })
              if (!currentAccount()) return { ok: false, message: '接收账号已改变' }
              return {
                ok: true,
                message: [details, preview.note, image ? '' : '本次无法附图']
                  .filter(Boolean)
                  .join('。'),
                image,
              }
            },
          }),
        )
      }

      if (ctx.root.config.stickers.enabled && libraries.of(bot).available(1).length) {
        const idField = str('list_stickers 的准确 ID；用户明确指刚发的那张时可填 last，仅限当前聊天最近 15 分钟')
        const find = (store, id) => id === 'last' ? store.lastSent(current) : String(id || '')
        if (permitted(3)) tools.push(accountTool({
          name: 'edit_sticker',
          description: '用户纠正角色或要求修改已收藏表情时，原位修改标注，保留原图。可直接提供字段，或只填 hint 按原图和纠正重新识别。目标不明先核对。',
          properties: {
            id: idField, name: str('新名称'), description: str('画面描述'), subject: str('角色名'),
            category: str('分类'), tags: { type: 'array', items: { type: 'string' } },
            hint: str('请视觉模型按这条说明纠正，例如图中是米雪儿'),
          },
          required: ['id'],
          async execute(args, { store, currentAccount }) {
            if (!permitted(3)) return { ok: false, message: '需要权限 3' }
            const id = find(store, args.id)
            if (!id) return { ok: false, message: '请核对素材 ID' }
            const r = args.hint ? await store.correct(id, String(args.hint), undefined, () => currentAccount() && permitted(3))
              : store.edit(id, args)
            return { ok: r.ok, message: r.ok ? '已更新 ' + [r.item.name, r.item.description, r.item.subject].filter(Boolean).join(' · ') : r.message }
          },
        }))
        if (permitted(3)) tools.push(accountTool({
          name: 'delete_sticker',
          description: '仅在对方明确要求移除某一张表情时，从本账号表情库删除。不会删除平台收藏。不要猜测目标。',
          properties: { id: idField }, required: ['id'],
          async execute({ id }, { store }) {
            if (!permitted(3)) return { ok: false, message: '需要权限 3' }
            const key = find(store, id)
            if (!key) return { ok: false, message: '没有刚发出的表情，请核对素材 ID' }
            const r = await store.remove(key, { remote: false })
            return { ok: r.ok, message: r.ok ? '已从本账号表情库移除' : r.reason }
          },
        }))
      }

      const order = session?.toolRound && ctx.turnFromOwner(sessionId)
        ? pictureOrder(session, () => hub.recentImages(current) ?? [])
        : undefined
      const saveTool = (legacy: boolean) => accountTool(saveStickerTool({
        ctx, bot, chat, sessionId, session, levelOf, pickedRounds, order,
      }, legacy))
      tools.push(Object.assign(saveTool(false), { legacyTools: [saveTool(true)] }))
      if (libraries.source(bot)?.list && ctx.turnFromOwner(sessionId))
        tools.push(
          accountTool({
            name: 'import_stickers',
            outputSchema: toolResultSchema({
              added: int('新导入数'),
              existed: int('已存在数'),
              failed: int('下载或导入失败数'),
              total: int('平台收藏总数'),
            }),
            description:
              '把账号收藏里已有的表情全部导进表情库（已经有的跳过），主人让你「导入收藏的表情」「同步一下收藏的表情」时用。',
            execute: async (_args, { store }) => {
              if (!ctx.turnFromOwner(sessionId))
                return { ok: false, message: '只有主人能让我导入收藏的表情' }
              return store.importFavorites()
            },
          }),
        )

      return tools
    },
    ['send_sticker', 'list_stickers', 'sticker_detail', 'edit_sticker', 'delete_sticker', 'save_sticker', 'import_stickers'],
  )
}
