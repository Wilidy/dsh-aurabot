import { readFileSync } from 'node:fs'
import { canCollectSticker } from '../../../src/chat/policy/rules/sticker.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { readSticker, type StickerSource } from '../../../src/core/message/media/sticker.ts'
import { formatBytes } from '../../../src/core/net/index.ts'
import { int, str, type ToolArgs } from '../../../src/tools/index.ts'
import type { StickerStore } from './library.ts'
import { squareSticker } from './square.ts'

const properties = {
  index: int('只选表情包。最近一条含表情的消息中，从 1 起正数第几张'),
  image_no: int('只选普通图片。最近半小时本聊天暂存中倒数第几张，从 1 起，跳过表情包'),
  latest_image: { type: 'boolean' as const, description: '兼容旧调用，true 等同 image_no=1' },
  painting: str('当前聊天的画作编号，如 #1'),
  auto_pick: {
    type: 'boolean' as const,
    description: '没有收到收藏要求时，主动挑普通梗图必须为 true。仅开启后可从主人私聊每轮挑一张，不选私人照片或敏感截图',
  },
  square: {
    type: 'boolean' as const,
    description: '普通图另做白底方形发送版，不裁切或放大。手动默认关闭，主动挑图默认开启，动图仍发原件',
  },
  name: str('表情备注（最多 12 字）'),
  tags: { type: 'array' as const, items: { type: 'string' as const }, description: '最多三个标签' },
}

const failure = (message: string) => ({ ok: false, message })
const stale = '指定图片已撤回、过期或引用失效，请重新发送原图。不会改存其他图片。'

// Tools are rebuilt on demand, including between the model seeing the prompt and
// calling save_sticker. Keep the original ordinals without retaining image payloads.
export function createPictureOrder() {
  const capture = (items: any[]) => items.map(({ userId, sticker, at, messageId, imageIndex, element }) => ({
    userId, sticker, at, messageId, imageIndex, image: element && new WeakRef(element),
  }))
  const orders = new WeakMap<symbol, { id: string; rows: ReturnType<typeof capture> }>()
  return (session, read) => {
    const round = session?.toolRound, id = session?.messageId
    if (typeof round !== 'symbol' || !id) return
    const previous = orders.get(round)
    if (previous?.id === id) return previous.rows
    const rows = capture(read())
    orders.set(round, { id, rows })
    return rows
  }
}

function validate(args: ToolArgs) {
  if (Object.keys(args).some(key => !Object.hasOwn(properties, key)))
    return '请直接在聊天里发送图片或表情，或指定当前聊天的画作编号'
  for (const key of ['latest_image', 'square', 'auto_pick']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') return key + ' 需要布尔值'
  }
  const { index, image_no, latest_image, painting } = args
  const selectors = [index !== undefined, image_no !== undefined, latest_image === true, painting !== undefined]
  if (selectors.filter(Boolean).length > 1) return '请只选一种图片来源'
  if (index !== undefined && !(Number.isSafeInteger(index) && Number(index) >= 1))
    return '表情编号从 1 开始'
  if (image_no !== undefined && !(Number.isSafeInteger(image_no) && Number(image_no) >= 1))
    return '普通图编号 image_no 必须是从 1 开始的整数'
  if (painting !== undefined && !/^#?\d{1,2}$/.test(String(painting)))
    return '请使用当前聊天的画作编号，如 #1'
  if ((args.auto_pick || args.square) && (index !== undefined || painting !== undefined))
    return '主动挑选和方形补边仅适用于普通图片'
}

interface Account {
  store: StickerStore
  connection?: StickerSource
  currentAccount: () => boolean
}

export function saveStickerTool(
  { ctx, bot, chat, sessionId, session, levelOf, pickedRounds, order },
  legacy: boolean,
) {
  const current = chat.chatId
  const config = () => ctx.root.config
  const recent = () => ctx.chat.recentImages(current) ?? []
  const present = pick => recent().some(row => row === pick || (
    row.element === pick.element && row.userId === pick.userId && row.sticker === pick.sticker &&
    row.messageId === pick.messageId && row.imageIndex === pick.imageIndex && row.at === pick.at
  ))
  const canCollect = (userId: string, manual: boolean) =>
    canCollectSticker(config(), {
      kind: chat.kind, userId, platform: bot.platform, botId: bot.id, authority: levelOf(userId),
    }, manual)
  return {
    name: legacy ? 'collect_sticker' : 'save_sticker',
    description: legacy ? '旧版收藏入口，省略编号时选最近一条表情消息中的第一张' :
      '收藏到本账号图库，可用于其他聊天。主人明确要求保存时，省略选择器取最近一张图或表情，唯有群聊暂存全是表情时优先主人。倒数第 N 张普通图用 image_no=N，表情包用 index，画作用 painting。未经要求主动挑图必须填 auto_pick=true。',
    properties,
    async execute(args: ToolArgs, { store, connection, currentAccount }: Account) {
      const error = validate(args)
      if (error) return failure(error)
      const { index, image_no, latest_image, painting, name, tags, square } = args
      const auto = args.auto_pick === true
      const byImage = image_no !== undefined || latest_image === true || auto
      const bySticker = index !== undefined || (legacy && !byImage && painting === undefined)
      const owner = () => ctx.turnFromOwner(sessionId)
      const turn = session?.toolRound
      const allowAuto = () => config().stickers.autoPickImages === true && !config().debug &&
        chat.kind === 'private' && session?.userId === chat.userId && session?.platformTurn &&
        typeof turn === 'symbol' && session.toolRound === turn && owner()
      if (!bySticker && painting === undefined && !owner())
        return failure('只有主人能让我直接保存最近的图片')
      if (auto && !allowAuto())
        return failure('主动挑图仅限已开启该功能的主人私聊')
      let pick, buf: Buffer
      if (painting !== undefined) {
        const p = ctx.get('paintings')?.resolve(current, painting)
        if (!p) return failure('找不到画作 ' + painting + '（编号可能已过期）')
        try {
          buf = readFileSync(p.path)
        } catch (error) {
          return failure('这张画的文件读不到了：' + error.message)
        }
      } else {
        const items = order && !bySticker
          ? order.map(({ image, ...row }) => ({ ...row, element: image?.deref() }))
          : recent()
        if (byImage) {
          // Count first, check the selected sender afterwards. Filtering first shifts the ordinal.
          const images = items.filter(item => !item.sticker)
          pick = images.at(-Number(image_no ?? 1))
          if (!pick) return failure('本聊天最近半小时暂存中只有 ' + images.length + ' 张普通图，编号越界或引用已失效，请重新发送')
        } else if (bySticker) {
          const stickers = items.filter(item => item.sticker)
          const last = stickers.at(-1)
          pick = last && stickers.filter(item =>
            last.messageId ? item.messageId === last.messageId : item.at === last.at,
          )[Number(index ?? 1) - 1]
        } else if (chat.kind === 'group' && items.every(item => item.sticker)) {
          // Preserve the existing sticker-only group shortcut. In a mixed history,
          // never turn "the last image" into an older, eligible sender's picture.
          const eligible = items.filter(item => canCollect(item.userId, true))
          pick = eligible.findLast(item => levelOf(item.userId) >= 4) ?? eligible.at(-1)
        } else {
          pick = items.at(-1)
        }
        if (!pick) return failure('最近半小时这个聊天里没有符合收藏来源的图片或表情，请直接把图片发过来')
        if (pick.element?.type !== 'image' || (order && !bySticker && !present(pick))) return failure(stale)
        if (!canCollect(pick.userId, !bySticker) || (auto && pick.userId !== chat.userId))
          return failure('指定图片不符合本账号的收藏来源设置，不会改存其他图片')
        if (square && pick.sticker) return failure('方形补边仅适用于普通图片，请用 image_no 指定图片')
      }

      if (auto && pickedRounds.has(turn)) return failure('每轮只能主动挑选一张普通图片')
      const slot = auto ? store.reserveCollection() : undefined
      if (auto && !slot) return failure('这小时收够了，主动挑图与偷表情共用额度')
      if (auto) pickedRounds.add(turn)
      let saved = false
      try {
        const ordinary = pick && !pick.sticker
        if (pick) {
          try {
            buf = await readSticker(pick.element, fileLimitBytes(config()), connection)
          } catch (error) {
            return failure('这张图下载失败了，引用可能已失效：' + error.message)
          }
        }
        const limit = fileLimitBytes(config())
        if (buf.length > limit) return failure('文件太大：' + formatBytes(buf.length) + '，上限 ' + formatBytes(limit))
        const wantsSquare = ordinary && (square ?? auto)
        const sendSquare = wantsSquare
          ? await squareSticker(buf, config().local?.ffmpegPath, ctx.signal).catch(() => undefined)
          : undefined

        if (!currentAccount() || (turn && turn !== session?.toolRound) ||
            (!bySticker && pick && !owner()) ||
            (pick && !canCollect(pick.userId, !bySticker)) ||
            (auto && (!allowAuto() || !slot.valid()))) return failure('接收账号、权限或收藏设置已改变')
        // A revoked / expired reference must not become a new selection while downloading.
        if (pick && !present(pick)) return failure(stale)
        const syncImage = ordinary && bot.platform === 'qq' && config().stickers.syncImages === true
        const result = await store.addFromBuffer(buf, {
          name: String(name || '').trim().slice(0, 12),
          tags: Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string').slice(0, 3) : [],
          from: painting ? 'painting' : bySticker || auto ? current : 'tool',
          element: pick?.element,
          upload: !ordinary || syncImage,
          autoPick: auto,
          sendSquare,
        })
        if (!result.ok) return failure(result.reason || '没存成')
        saved = !result.existed
        if (saved && auto) await store.trim(result.item.md5)
        return {
          ok: true,
          message: (result.existed ? '库里已经有这张了' : '存好了') + '「' + (result.item.name || '未命名') + '」' +
            (saved && wantsSquare && !result.item.square ? '，动图或无法补边，发送时仍用原件' : '') +
            (saved && syncImage && !result.item.emojiId ? '，已保存在本地，QQ 收藏同步未确认' : ''),
        }
      } finally {
        slot?.finish(saved)
        if (auto && !saved) pickedRounds.delete(turn)
      }
    },
  }
}
