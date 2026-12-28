import { existsSync, readFileSync } from 'node:fs'
import { formatBytes } from '../../../src/core/net/index.ts'
import { PANEL_UPLOAD_MAX_BYTES } from './store.ts'
import type { stickerLibraries } from './library.ts'

export function stickerPanel(ctx, libraries: ReturnType<typeof stickerLibraries>) {
  const http = ctx.server
  const account = (req) => {
    const q = http.query(req)
    if (q.profileId) throw Error('表情库已按机器人实例管理，请刷新后重新选择。')
    const bot = libraries.pick(q.botId, q.platform, q.selfId)
    if (!bot) throw Error('请选择表情库所属的机器人，账号变化后请重新选择。')
    return bot
  }
  const select = (req) => libraries.of(account(req))
  ctx.server.get('/stickers', async (req) => {
    const q = http.query(req)
    const limit = Math.min(200, Math.max(1, Math.trunc(Number(q.limit) || 40)))
    const offset = Math.max(0, Math.trunc(Number(q.offset) || 0))
    const bot = account(req)
    const store = libraries.of(bot)
    const library = store.library()
    const all = library.items.slice().reverse()
    return {
      ok: true,
      favorites: Boolean(libraries.source(bot)?.list),
      batch: store.importStatus(library),
      items: all.slice(offset, offset + limit),
      total: all.length,
      hasMore: offset + limit < all.length,
    }
  })
  ctx.server.get('/sticker/image', async (req, res) => {
    const it = select(req)
      .library()
      .items.find((i) => i.md5 === http.query(req).md5)
    if (!it || !existsSync(select(req).stickerPath(it))) return http.send(res, 404, '')
    const ext = it.file.split('.').pop()
    http.send(
      res,
      200,
      readFileSync(select(req).stickerPath(it)),
      ext === 'png'
        ? 'image/png'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg',
    )
  })
  ctx.server.post('/sticker/rename', async (req) => {
    const b = await http.body(req)
    const store = select(req)
    if (b.hint !== undefined)
      return store.correct(b.md5, b.hint, b.expected, () => select(req) === store)
    return store.edit(b.md5, b, b.expected)
  })
  ctx.server.post('/sticker/delete', async (req) => {
    const b = await http.body(req)
    return select(req).remove(b.md5, { remote: b.remote !== false })
  })

  ctx.server.post('/sticker/delete-batch', async (req) => {
    const b = await http.body(req)
    const list = Array.isArray(b.md5s) ? b.md5s : b.md5 ? [b.md5] : []
    return select(req).removeMany(list, { remote: b.remote !== false })
  })

  ctx.server.post('/sticker/caption-all', async (req) => {
    const b = await http.body(req)
    return select(req).captionLibrary({ all: b.all === true, limit: Number(b.limit) || 0, md5s: b.md5s, batch: b.batch })
  })
  ctx.server.get('/sticker/caption-status', async (req) => ({
    ok: true,
    ...select(req).captionStatus(Number(http.query(req).since)),
  }))
  ctx.server.post('/sticker/caption-stop', async (req) => ({
    ok: true,
    ...select(req).captionCancel(),
  }))
  ctx.server.get('/sticker/import-status', (req) => select(req).importStatus())
  ctx.server.post('/sticker/import-favorites', async (req) => {
    const body = await http.body(req)
    const bot = account(req)
    return body?.background ? libraries.startImport(bot) : libraries.of(bot).importFavorites()
  })
  ctx.server.post('/sticker/upload', async (req) => {
    const b = await http.body(req)
    const buf = Buffer.from(String(b.data || '').replace(/^data:[^,]+,/, ''), 'base64')
    if (!buf.length) return { ok: false, message: '图片是空的' }

    if (buf.length > PANEL_UPLOAD_MAX_BYTES)
      return {
        ok: false,
        message: `图片太大：${formatBytes(buf.length)}，面板上传最多 ${formatBytes(PANEL_UPLOAD_MAX_BYTES)}`,
      }
    return select(req).addFromBuffer(buf, {
      name: b.name || '',
      tags: b.tags || [],
      from: 'panel',
      upload: b.syncFavorites !== false,
    })
  })
}
