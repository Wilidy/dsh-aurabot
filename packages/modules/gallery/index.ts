import { readFileSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'
import { listPersonas, readPersona, personaNow, safeId } from '../../../src/persona/personas.ts'
import { dataDir } from '../../../src/core/store/index.ts'
import { elementBytes, fetchImage } from '../../../src/core/net/index.ts'
import { Schema } from '../../sdk/index.ts'
import { bool, defineTool, int, str } from '../../../src/tools/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { permits } from '../../../src/core/config/permissions.ts'
import { folderLimit, folderTools, registerFolderRoutes } from './folder.ts'
import { createGalleryStore } from './store.ts'
import { normalizeLocalPath, isLocalImageSource, matchesRecentLocalPath } from './local-images.ts'

export function personaGalleryDir(personaId: string): string {
  const sid = safeId(personaId) || 'default'
  return dataDir('persona-data', sid, 'gallery')
}

export const name = '机器人的文件夹'
export const version = '1.0.0'
export const description = '按人格长期保存图片、文档和压缩包，编辑时使用独立工作副本。'
export const usage = '在「工作区」打开机器人文件夹。原件只读，修改时先复制到工作区，再收录为新版本。'

export const config = Schema.object({
  maxFileSizeMb: Schema.number().min(1).max(50).step(1).default(15).title('单个文件大小上限（MB）'),
  maxItemsPerPersona: Schema.number()
    .min(50)
    .max(5000)
    .step(50)
    .default(500)
    .title('每个人格最多保存的文件数'),
})

const MIN_MANAGE_AUTHORITY = 5

export function apply(ctx: PluginContext) {
  ctx.prompt.section('gallery',
    () => ctx.root.config.files?.folderEnabled === false ? '' : '机器人的文件夹按人格隔离。明确要求长期保存时先按用途分类，图片可用 gallery_save。主人要求收录附件或工作区文件时使用 folder_archive，检索用 gallery_list，发送用 folder_send。原件只读，修改请先用 folder_checkout 创建工作副本，再另存新版本。不要把文件路径发给用户。',
  )

  function storeFor(personaId: string) {
    const dir = personaGalleryDir(personaId)
    return createGalleryStore(dir, {
      maxItems: Number(ctx.config.maxItemsPerPersona) || 500,
    })
  }

  const available = () => listPersonas().map(({ id, name }) => ({ id, name }))
  const gallery = (req, listing = false) => {
    const q = ctx.server.query(req)
    const personas = listing ? available() : []
    const id = q.persona || personaNow(ctx.root.config)
    if (!id || safeId(id) !== id || !(listing ? personas.some(p => p.id === id) : readPersona(id))) throw Error('请选择有效的人格')
    return { personas, id, store: storeFor(id), q }
  }
  registerFolderRoutes(ctx, gallery)
  ctx.server?.get?.('/gallery/library', (req) => {
    const { personas, id, store, q } = gallery(req, true)
    const all = store.syncDisk().items.sort((a, b) => b.at - a.at)
    const categories = new Map<string, number>()
    for (const item of all) categories.set(item.category, (categories.get(item.category) || 0) + 1)
    const query = q.query?.trim().toLowerCase()
    const filtered = all.filter(item => (q.images !== '1' || /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(item.mime)) &&
      (!q.category || item.category === q.category) &&
      (!query || [item.name, item.category, item.note, ...(item.tags || [])].join(' ').toLowerCase().includes(query)))
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0))
    return {
      ok: true, personas, id, maxBytes: folderLimit(ctx), categories: Array.from(categories, ([name, count]) => ({ name, count })),
      total: all.length, matched: filtered.length,
      items: filtered.slice(offset, offset + 48).map(({ id, name, category, tags, note, width, height, at, mime, bytes, filename, previous }) =>
        ({ id, name, category, tags, note, width, height, at, mime, bytes, filename, previous })),
    }
  }, { access: 'panel' })
  ctx.server?.get?.('/gallery/image', (req, res) => {
    const { store, q } = gallery(req)
    const item = store.indexed(String(q.id), String(q.category))
    const file = item && store.absPath(item)
    if (!file || !realpathSync(file).startsWith(realpathSync(store.root) + sep)) return ctx.server.send(res, 404, '')
    const data = readFileSync(file)
    const mime = mimeOf(data)
    if (!/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime)) return ctx.server.send(res, 415, '')
    return ctx.server.send(res, 200, data, mime)
  }, { access: 'panel' })

  ctx.toolSummary?.(({ tools }) => [
    tools.includes('gallery_list') && '查询文件夹',
    tools.includes('folder_archive') && '收录文件',
    tools.includes('folder_checkout') && '创建工作副本',
    tools.includes('folder_send') && '发送文件',
    tools.includes('gallery_save') && '保存图片',
    tools.includes('gallery_send') && '发送图库图片',
    tools.includes('gallery_manage') && '管理图库',
  ].filter(Boolean).join('、'))
  ctx.tool(
    (where) => {
      const { chat, target, session } = where
      if (!target || !chat || ctx.root.config.files?.folderEnabled === false || !['private', 'group'].includes(target.type)) return []
      const maxBytes = folderLimit(ctx)
      const resolveStore = () => {
        const cfg = ctx.root.config
        const personaId = where.personaId || personaNow(cfg)
        return { personaId, store: storeFor(personaId) }
      }
      const authority = () => {
        const val = Number(session?.authority ?? 0)
        return Number.isFinite(val) ? val : 0
      }

      const tools = [
        ...folderTools(ctx, where, () => resolveStore().store),
        defineTool({
          name: 'gallery_save',
          always: true,
          description:
            '将图片保存到当前人格专属的分类图库文件夹中（支持聊天最近收到的图片、网络图片 URL、data/base64，或主人的本地 file:// 路径）。请提供清晰分类文件夹名、名称、标签与备注。',
          properties: {
            category: str('分类文件夹名，例如「泳装图」「群友女装照」「风景」「日常」'),
            url: str(
              '可选：图片来源地址（http(s)://、data:image/...、base64://、file:// 或本地路径）；省略则自动保存当前聊天最近收到的图片',
            ),
            index: int('省略 url 时有效：取当前聊天最近第几张图（1 表示最新一张，默认 1）'),
            name: str('可选：图片简短名称'),
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：便于日后检索的关键词标签列表',
            },
            note: str('可选：画面内容描述、人物或来源备注'),
          },
          required: ['category'],
          execute: async ({ category, url, index, name: title, tags, note }) => {
            const { personaId, store } = resolveStore()
            const bot = ctx.bots.get(target.botId, target.platform)
            const recent = (ctx.chat.available ? ctx.chat.recentImages(chat.chatId) : []) || []
            const rawUrl = String(url ?? '').trim()
            let buffer: Buffer
            let sourceDesc = rawUrl
            try {
              if (!rawUrl) {
                const pickIndex = Math.max(1, Math.min(20, Number(index) || 1))
                const picked = recent[recent.length - pickIndex]
                if (!picked?.element) {
                  return {
                    ok: false,
                    message: '当前聊天最近没有可保存的图片，请先发图或提供图片 URL。',
                  }
                }
                const attrs = picked.element.attrs || {}
                const normalizedEl = {
                  ...picked.element,
                  attrs: {
                    ...attrs,
                    ...(attrs.url || !attrs.src ? {} : { url: attrs.src }),
                  },
                }
                buffer = await elementBytes(normalizedEl, bot, {
                  maxBytes,
                  allowLocal: true,
                  timeoutMs: 20000,
                })
                sourceDesc = `chat:${chat.chatId}${picked.messageId ? '#' + picked.messageId : ''}`
              } else if (isLocalImageSource(rawUrl)) {
                if (authority() < MIN_MANAGE_AUTHORITY && !matchesRecentLocalPath(recent, rawUrl)) {
                  return {
                    ok: false,
                    message: `权限不足：仅权限等级 ≥ ${MIN_MANAGE_AUTHORITY} 的主人或当前聊天刚收到的图片路径允许从本地文件导入图库。`,
                  }
                }
                const localPath = normalizeLocalPath(rawUrl)
                buffer = await fetchImage(localPath, { maxBytes, allowLocal: true })
                sourceDesc = 'local-file'
              } else if (/^https?:\/\//i.test(rawUrl)) {
                let asset: Buffer | null = null
                const reader = bot as
                  | { readAsset?: (src: string, limit?: number) => Promise<Buffer | null> }
                  | undefined
                if (typeof reader?.readAsset === 'function') {
                  try {
                    asset = await reader.readAsset(rawUrl, maxBytes)
                  } catch {}
                }
                buffer =
                  asset && asset.length
                    ? asset
                    : await fetchImage(rawUrl, { maxBytes, allowLocal: false, timeoutMs: 20000 })
              } else {
                buffer = await fetchImage(rawUrl, { maxBytes, allowLocal: false, timeoutMs: 20000 })
              }
            } catch (error) {
              return {
                ok: false,
                message: `图片获取失败：${error instanceof Error ? error.message : String(error)}`,
              }
            }
            try {
              const saved = store.save({
                buffer,
                category: String(category || ''),
                name: title ? String(title) : '',
                tags: Array.isArray(tags) ? tags.map(String) : [],
                note: note ? String(note) : '',
                source: sourceDesc,
                addedBy: String(session?.userId || ''),
                chatId: chat.chatId,
              })
              const extra = saved.deduplicated
                ? saved.movedFrom
                  ? `（图库已有相同图片，已从「${saved.movedFrom}」移至「${saved.item.category}」并更新备注）`
                  : '（图库已有相同图片，已更新标签/备注）'
                : ''
              return {
                ok: true,
                personaId,
                deduplicated: saved.deduplicated,
                item: saved.item,
                message: `已存入人格「${personaId}」图库分类「${saved.item.category}」：${saved.item.name}（id: ${saved.item.id}）${extra}`,
              }
            } catch (error) {
              return {
                ok: false,
                message: `保存图片失败：${error instanceof Error ? error.message : String(error)}`,
              }
            }
          },
        }),
        defineTool({
          name: 'gallery_list',
          summary: '按分类或关键词检索机器人的文件夹',
          description:
            '检索当前人格的图库图片和有权限读取的文件原件，返回 ID、分类、名称和备注。',
          properties: {
            category: str('可选：按分类文件夹名筛选，如「泳装图」「群友女装照」'),
            query: str('可选：按名称、标签或备注关键词搜索'),
            limit: int('可选：最多返回条数（默认 30，最多 100）'),
          },
          execute: async ({ category, query, limit }) => {
            const { personaId, store } = resolveStore()
            const includeFiles = authority() >= MIN_MANAGE_AUTHORITY && permits(ctx.root.config, authority(), 'localRead')
            const cats = store.categories(includeFiles)
            const result = store.list({
              includeFiles,
              category: category ? String(category) : '',
              query: query ? String(query) : '',
              limit: Number(limit) || 30,
            })
            const catSummary = cats.length
              ? cats.map((c) => `${c.category}(${c.count})`).join('、')
              : '暂无分类'
            const itemSummary = result.items.length
              ? result.items
                  .map(
                    (i) =>
                      `[${i.id}] ${i.category}/${i.name}${i.tags?.length ? ` [${i.tags.join('/')}]` : ''}${i.note ? `：${i.note}` : ''}`,
                  )
                  .join('\n')
              : '未找到匹配的文件'
            return {
              ok: true,
              personaId,
              total: result.total,
              matched: result.matched,
              categories: cats.map(({ category, count }) => ({ category, count })),
              items: result.items.map(({ id, name, category, note, tags, bytes, previous }) =>
                ({ id, name, category, note, tags, bytes, previous })),
              message: `人格「${personaId}」的文件夹共 ${result.total} 项；分类：${catSummary}\n${itemSummary}`,
            }
          },
        }),
      ]
      const account = ctx.bots.get(target.botId, target.platform)
      if (ctx.chat.available && account?.status === 'online' && account.supports('image', target.type)) tools.push(
        defineTool({
          name: 'gallery_send',
          summary: '从图库选图并发送',
          description:
            '从当前人格的分类图库中挑选并发送 1~3 张图片到当前聊天。可按 id 精确发送，或按分类文件夹与关键词抽取发送。',
          properties: {
            id: str('可选：精确指定图片 ID'),
            category: str('可选：分类文件夹名，例如「泳装图」「群友女装照」'),
            query: str('可选：按名称/标签/备注关键词筛选'),
            count: int('可选：发送张数（1~3，默认 1）'),
            random: bool('可选：多个候选时是否随机抽取（默认 true）'),
          },
          execute: async ({ id, category, query, count, random }) => {
            const bot = ctx.bots.get(target.botId, target.platform)
            if (!bot || bot.status !== 'online') return { ok: false, message: '接收账号未连接。' }
            if (!bot.supports('image', target.type))
              return { ok: false, message: '当前会话不支持发送图片。' }
            if (!ctx.chat.available) return { ok: false, message: '聊天服务尚未就绪。' }
            const { personaId, store } = resolveStore()
            const wantCount = Math.max(1, Math.min(3, Number(count) || 1))
            const picked: Array<{ id: string; category: string; name: string; absPath: string }> =
              []
            if (id) {
              const hit = store.get(String(id))
              if (!hit) return { ok: false, message: `图库里没找到 ID 为 ${id} 的图片。` }
              picked.push({
                id: hit.item.id,
                category: hit.item.category,
                name: hit.item.name,
                absPath: hit.absPath,
              })
            } else {
              const found = store.list({
                category: category ? String(category) : '',
                query: query ? String(query) : '',
                limit: 100,
              })
              const pool = found.items.slice()
              if (!pool.length) {
                const cats = store.categories().map((c) => `${c.category}(${c.count})`)
                return {
                  ok: false,
                  message: cats.length
                    ? `图库里没有匹配的图片。当前已有分类：${cats.join('、')}`
                    : `人格「${personaId}」图库目前是空的。`,
                }
              }
              if (random !== false && pool.length > 1) {
                for (let i = pool.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1))
                  const tmp = pool[i]
                  pool[i] = pool[j]
                  pool[j] = tmp
                }
              }
              for (const item of pool) {
                if (picked.length >= wantCount) break
                const absPath = store.absPath(item)
                if (absPath) {
                  picked.push({ id: item.id, category: item.category, name: item.name, absPath })
                }
              }
            }
            if (!picked.length) return { ok: false, message: '没有可发送的图片文件。' }
            const sent: Array<{ id: string; category: string; name: string }> = []
            const errors: string[] = []
            for (const entry of picked) {
              try {
                const res = await ctx.chat.sendImage(
                  chat.chatId,
                  entry.absPath,
                  undefined,
                  undefined,
                  {
                    strict: true,
                  },
                )
                if (res) {
                  sent.push({ id: entry.id, category: entry.category, name: entry.name })
                } else {
                  errors.push(`${entry.name}：发送未完成`)
                }
              } catch (error) {
                errors.push(
                  `${entry.name}：${error instanceof Error ? error.message : String(error)}`,
                )
              }
            }
            if (!sent.length) {
              return { ok: false, message: `发图失败：${errors.join('；') || '未知错误'}` }
            }
            return {
              ok: true,
              personaId,
              sent,
              message:
                `已发送 ${sent.length} 张图库图片：` +
                sent.map((s) => `${s.category}/${s.name}(${s.id})`).join('、') +
                (errors.length ? `；失败：${errors.join('；')}` : ''),
            }
          },
        }),
      )
      if (authority() >= MIN_MANAGE_AUTHORITY) tools.push(
        defineTool({
          name: 'gallery_manage',
          summary: '整理、修改或删除图库图片',
          description:
            '管理当前人格图库（删除图片、移动图片到新分类、重命名分类文件夹、修改图片名称/标签/备注）。严格要求操作者权限等级 ≥ 5。',
          properties: {
            action: {
              type: 'string',
              enum: ['delete', 'move', 'rename_category', 'update'],
              description: '管理操作类型',
            },
            id: str('图片 ID（delete / move / update 时必填）'),
            category: str('目标分类名（move 时必填）或原分类名（rename_category 时必填）'),
            newCategory: str('新分类名（rename_category 时必填）'),
            name: str('可选：更新后的图片名称（update 时使用）'),
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：更新后的标签列表（update 时使用）',
            },
            note: str('可选：更新后的备注（update 时使用）'),
          },
          required: ['action'],
          execute: async ({ action, id, category, newCategory, name: title, tags, note }) => {
            if (authority() < MIN_MANAGE_AUTHORITY) {
              return {
                ok: false,
                message: `权限不足：图库管理操作需要权限等级 ≥ ${MIN_MANAGE_AUTHORITY}（当前 ${authority()}）。`,
              }
            }
            const { personaId, store } = resolveStore()
            const op = String(action || '')
              .trim()
              .toLowerCase()
            if (op === 'delete') {
              if (!id) return { ok: false, message: '请提供要删除的图片 ID' }
              const removed = store.remove(String(id))
              return removed
                ? {
                    ok: true,
                    personaId,
                    message: `已从图库删除「${removed.category}/${removed.name}」（id: ${removed.id}）`,
                  }
                : { ok: false, message: `未找到 ID 为 ${id} 的图片` }
            }
            if (op === 'move') {
              if (!id || !category)
                return { ok: false, message: 'move 操作需要提供 id 和目标 category' }
              const moved = store.move(String(id), String(category))
              if (!moved) return { ok: false, message: `未找到 ID 为 ${id} 的图片` }
              return {
                ok: true,
                personaId,
                item: moved.item,
                message: moved.moved
                  ? `已将图片 ${moved.item.id} 移动到分类「${moved.item.category}」`
                  : `图片 ${moved.item.id} 已在分类「${moved.item.category}」中`,
              }
            }
            if (op === 'rename_category') {
              if (!category || !newCategory)
                return { ok: false, message: 'rename_category 需要提供原 category 和 newCategory' }
              const res = store.renameCategory(String(category), String(newCategory))
              return {
                ok: true,
                personaId,
                ...res,
                message: res.count
                  ? `已将分类「${res.from}」下的 ${res.count} 张图片迁移到「${res.to}」`
                  : `分类「${res.from}」下没有可迁移的图片`,
              }
            }
            if (op === 'update') {
              if (!id) return { ok: false, message: 'update 操作需要提供图片 id' }
              const updated = store.update(String(id), {
                ...(title !== undefined ? { name: String(title) } : {}),
                ...(tags !== undefined
                  ? { tags: Array.isArray(tags) ? tags.map(String) : String(tags) }
                  : {}),
                ...(note !== undefined ? { note: String(note) } : {}),
              })
              return updated
                ? {
                    ok: true,
                    personaId,
                    item: updated,
                    message: `已更新图库图片 ${updated.id} 的元信息`,
                  }
                : { ok: false, message: `未找到 ID 为 ${id} 的图片` }
            }
            return { ok: false, message: `不支持的操作类型：${op}` }
          },
        }),
      )
      return tools
    },
    ['gallery_save', 'gallery_list', 'gallery_send', 'gallery_manage', 'folder_archive', 'folder_checkout', 'folder_send'],
  )

  return {
    storeFor,
  }
}
