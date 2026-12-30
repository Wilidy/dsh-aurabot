import { readSticker, type StickerSource } from '../../../src/core/message/media/sticker.ts'
import { stickerLabel } from '../../../src/core/message/media/sticker-label.ts'
import { h } from 'aurabot'
import type { Element } from '../../../src/core/message/element/element.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { dataDir, readJson, writeJson } from '../../../src/core/store/index.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { imageSize, mimeOf, stickerSizeOk } from '../../../src/core/message/media/inspect.ts'
import type { GifGridResult } from '../gif-to-grid/engine.ts'
import { askModel, canSeeImages } from '../../../src/core/llm/index.ts'
import { manuallySaved, matchSticker, pickForReply, pickEvict } from './selection.ts'
import { gifHint, createRecognition } from './recognition.ts'
import { createLibraryJobs } from './library-jobs.ts'
import { applyCaption, displaySticker, protectedFields, stickerRule } from './naming.ts'
import { createNamePreview } from './naming-preview.ts'

export { DEFAULT_TAGS, matchSticker, NEVER_RANDOM, pickForReply, pickEvict } from './selection.ts'

interface AddOptions {
  favorite?: { id: string; selfId: string; emojiId?: string }
  deferLabel?: boolean
  name?: string
  tags?: string[]
  from?: string
  upload?: boolean
  element?: Element
  sendSquare?: Buffer
  autoPick?: boolean
}
const metadataOf = (element?: Element) =>
  Object.fromEntries(
    Object.entries(element?.attrs ?? {}).filter(
      ([key, value]) =>
        key.includes(':') &&
        !(typeof value === 'string' && /^(?:https?:|data:|file:)/i.test(value)),
    ),
  )

type RemoveOptions = { remote?: boolean }

interface StoreOptions {
  dsh: Parameters<typeof canSeeImages>[0]
  generate?: (options: any) => Promise<string>
  getConfig: () => any
  grid?: (buf: Buffer) => Promise<GifGridResult>
  source?: () => StickerSource | undefined
  log: { info: Function; warn: Function; debug: Function }
  directory?: string
}

export const PANEL_UPLOAD_MAX_BYTES = 20 * 1024 * 1024

const ext = (mime) =>
  ({ 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' })[mime] || 'jpg'

export function createStickerStore({
  dsh,
  generate = (options) => askModel(dsh, options),
  getConfig,
  source = () => undefined,
  log,
  grid,
  directory = dataDir('stickers'),
}: StoreOptions) {
  const recent: number[] = []
  let collecting = 0
  // Reserve before downloading. A duplicate, stale account or failed write releases its slot.
  function reserveCollection() {
    const now = Date.now()
    while (recent.length && now - recent[0] >= 3600_000) recent.shift()
    const available = () => (getConfig().stickers.maxPerHour ?? 5) - recent.length - collecting
    if (lifetime.signal.aborted || available() < 1) return
    collecting++
    let pending = true
    return {
      valid: () => pending && !lifetime.signal.aborted && available() >= 0,
      finish(saved = false) {
        if (!pending) return
        pending = false
        collecting--
        if (saved) recent.push(Date.now())
      },
    }
  }
  const indexFile = join(directory, 'index.json')
  const loadLibrary = () => {
    const data = readJson(indexFile, () => ({ items: [] }))
    return Array.isArray(data?.items) ? data : { items: [] }
  }
  const saveLibrary = (lib) => writeJson(indexFile, lib)
  const stickerPath = (item) => join(directory, basename(String(item.file)))
  const squarePath = (item) => join(directory, 'send-' + basename(String(item.md5)) + '.png')
  function saveAddition(lib, item, sendSquare: Buffer | undefined, changed: boolean, original?: Buffer) {
    const path = stickerPath(item)
    const freshFile = original && !existsSync(path)
    const derivative = squarePath(item)
    const makeSquare = sendSquare && sendSquare.length <= fileLimitBytes(getConfig()) &&
      !(item.square && existsSync(derivative))
    if (!changed && !makeSquare) return false
    // Index the optional derivative before writing it. A failed index commit must never
    // leave behind a detached sending copy. Missing derivatives fall back to the original.
    if (makeSquare) item.square = true
    try {
      if (original) writeFileSync(path, original)
      saveLibrary(lib)
    } catch (error) {
      if (freshFile) {
        try { unlinkSync(path) } catch {}
      }
      throw error
    }
    if (makeSquare) {
      try {
        writeFileSync(derivative, sendSquare)
      } catch (error) {
        try { unlinkSync(derivative) } catch {}
        delete item.square
        saveLibrary(lib)
        log.debug('无法保存表情发送版，继续使用原图', error.message)
      }
    }
    return true
  }
  function library() {
    const lib = loadLibrary()
    const rule = stickerRule(getConfig())
    return { ...lib, items: lib.items.map(item => displaySticker(item, rule)) }
  }
  function available(limit = Infinity, score?: (item: any) => number) {
    const items = library().items
    if (score) items.sort((a, b) => score(b) - score(a) || b.at - a.at)
    const result = []
    for (const item of items) {
      if (!item.md5 || !item.file || !existsSync(stickerPath(item))) continue
      result.push(item)
      if (result.length >= limit) break
    }
    return result
  }
  const accountFor = (item) => {
    const account = source()
    return account && account.selfId === item.accountId ? account : undefined
  }
  async function syncFavorite(item, account: StickerSource | undefined) {
    if (!account?.add || !account.active() || lifetime.signal.aborted) return
    try {
      const id = await account.add(stickerPath(item))
      if (!id || !account.active() || lifetime.signal.aborted) return
      const latest = loadLibrary()
      const saved = latest.items.find(
        (row) => row.md5 === item.md5 && row.revision === item.revision,
      )
      if (!saved) return
      saved.emojiId = item.emojiId = id
      saved.accountId = item.accountId = account.selfId
      saveLibrary(latest)
      if (saved.name) await account.rename?.(id, saved.name)
    } catch (error) {
      log.debug('表情已保存到本地，收藏同步失败', error.message)
    }
  }

  const lifetime = new AbortController()
  const { caption, captionModelOf, preview, recognize, running, labels } = createRecognition({
    dsh, generate, getConfig, log, grid, directory, lifetime,
  })
  const {
    importFavorites, importStatus, captionStatus, captionCancel,
    captionTargets, captionLibrary, dispose,
  } = createLibraryJobs({
    getConfig, source, addFromBuffer, log, captionModelOf, loadLibrary, lifetime, running,
    stickerPath, dsh, recognize, saveLibrary, accountFor, library,
  })
  const naming = createNamePreview({ getConfig, loadLibrary, saveLibrary, stickerPath, recognize, labels, lifetime })

  async function collect(el: Element, from: string, current = () => true) {
    const cfg = getConfig().stickers
    if (getConfig().debug) return { ok: false, reason: '调试模式，不收表情' }
    if (!cfg.enabled || !cfg.collect) return { ok: false, reason: '偷表情关着' }
    const slot = reserveCollection()
    if (!slot) return { ok: false, reason: '这小时收够了' }
    try {
      return await collectReserved(el, from, current, slot)
    } finally {
      slot.finish()
    }
  }

  async function collectReserved(el: Element, from: string, current: () => boolean, slot: ReturnType<typeof reserveCollection>) {
    const account = source()
    let buf
    try {
      buf = await readSticker(el, fileLimitBytes(getConfig()), account)
    } catch (error) {
      return { ok: false, reason: '下载失败：' + error.message }
    }
    const cfg = getConfig().stickers
    if (
      !slot.valid() ||
      !current() ||
      !cfg.enabled || !cfg.collect || getConfig().debug ||
      (account && !account.active())
    )
      return { ok: false, reason: '收集已停止' }
    const { width, height } = imageSize(buf)
    if (!stickerSizeOk({ width, height, bytes: buf.length }, { maxSide: cfg.maxSide }))
      return {
        ok: false,
        reason: `尺寸不像表情（${width}x${height}，${Math.round(buf.length / 1024)}KB，上限 ${cfg.maxSide || 1024}px）`,
      }
    const md5 = createHash('md5').update(buf).digest('hex')
    const lib = loadLibrary()
    if (lib.items.some((i) => i.md5 === md5)) return { ok: false, reason: '已经有了' }
    const mime = mimeOf(buf)
    if (!mime.startsWith('image/')) return { ok: false, reason: '不是图片' }
    mkdirSync(directory, { recursive: true })
    const file = `collected-${md5}.${ext(mime)}`
    writeFileSync(join(directory, file), buf)
    const item = {
      md5,
      file,
      name: '',
      tags: [],
      from,
      at: Date.now(),
      width,
      height,
      bytes: buf.length,
      emojiId: '',
      accountId: '',
      revision: randomUUID(),
      summary: String(el.attrs.alt || '').replace(/[[\]]/g, ''),
      metadata: metadataOf(el),
    }
    lib.items.push(item)
    saveLibrary(lib)
    slot.finish(true)
    await syncFavorite(item, account)
    if (lifetime.signal.aborted || !current() || (account && !account.active())) return { ok: true, item }
    log.info(`收了一张表情 ${md5.slice(0, 8)}（${width}x${height}）`)
    await trim()

    labelInBackground(item, current)
    return { ok: true, item }
  }

  let pendingLabels = Promise.resolve()
  function labelInBackground(item, current = () => true) {
    if (!getConfig().stickers.caption) return
    const rule = stickerRule(getConfig())
    pendingLabels = pendingLabels
      .then(async () => {
        if (lifetime.signal.aborted || !current() || !getConfig().stickers.caption) return
        const saved = loadLibrary().items.find(
          (row) => row.md5 === item.md5 && row.revision === item.revision,
        )
        if (!saved || saved.edited || (stickerLabel(saved.description) && saved.category)) return
        const label = await recognize(readFileSync(stickerPath(saved)), saved.summary || '', false, rule ?? null)
        if (!label.name || lifetime.signal.aborted || !current()) return
        const lib = loadLibrary()
        const it = lib.items.find((row) => row.md5 === item.md5 && row.revision === item.revision)
        if (!it || it.edited !== saved.edited) return
        // 在途切换人格或规则时，只写通用标注。
        const currentRule = stickerRule(getConfig())
        applyCaption(it, label, false, JSON.stringify(currentRule) === JSON.stringify(rule) ? rule : undefined)
        delete it.importBatch
        saveLibrary(lib)
        if (it.emojiId) await accountFor(it)?.rename?.(it.emojiId, it.name)
      })
      .catch((error) => log.warn('表情整理失败：', error.message))
  }

  async function addFromBuffer(
    buf,
    {
      name = '', tags = [], from = 'manual', upload = true, deferLabel = false,
      element, favorite, sendSquare, autoPick = false,
    }: AddOptions = {},
  ) {
    if (lifetime.signal.aborted) return { ok: false, reason: '插件已卸载' }
    const account = upload ? source() : undefined
    const md5 = createHash('md5').update(buf).digest('hex')
    const lib = loadLibrary()
    const exist = lib.items.find((i) => i.md5 === md5)
    if (exist) {
      if (autoPick) return { ok: true, item: exist, existed: true, touched: false }
      let touched = false
      if (favorite?.emojiId && (!exist.accountId || exist.accountId === favorite.selfId)) {
        touched = exist.emojiId !== favorite.emojiId || exist.accountId !== favorite.selfId
        exist.emojiId = favorite.emojiId
        exist.accountId = favorite.selfId
      }
      const manual = new Set(protectedFields(exist))
      if (name && !exist.name && !manual.has('name')) {
        manual.add('name')
        exist.name = String(name).slice(0, 12)
        touched = true
      }
      if (Array.isArray(tags) && tags.length && !(exist.tags || []).length && !manual.has('tags')) {
        manual.add('tags')
        exist.tags = tags
        touched = true
      }
      if (touched) exist.manualFields = [...manual]
      touched = saveAddition(lib, exist, sendSquare, touched)
      return { ok: true, item: exist, existed: true, touched }
    }
    const max = getConfig().stickers.maxLibrary
    if (autoPick && lib.items.length >= max && lib.items.filter(manuallySaved).length >= max)
      return { ok: false, reason: '图库已被手动收藏的图片占满，未主动收图' }
    const mime = mimeOf(buf)
    if (!mime.startsWith('image/')) return { ok: false, reason: '不是图片' }
    mkdirSync(directory, { recursive: true })
    const file = `manual-${md5}.${ext(mime)}`
    const { width, height } = imageSize(buf)
    const item = {
      md5,
      file,
      name: String(name).slice(0, 12),
      manualFields: autoPick ? [] : [...(name ? ['name'] : []), ...(tags.length ? ['tags'] : [])],
      tags,
      from,
      metadata: metadataOf(element),
      ...(favorite && { importBatch: favorite.id }),
      at: Date.now(),
      width,
      height,
      bytes: buf.length,
      emojiId: favorite?.emojiId || '',
      accountId: favorite?.selfId || '',
      revision: randomUUID(),
    }
    if (favorite) lib.importBatch = { id: favorite.id, selfId: favorite.selfId }
    lib.items.push(item)
    saveAddition(lib, item, sendSquare, true, buf)
    if (!deferLabel) labelInBackground(item)
    await syncFavorite(item, account)
    return { ok: true, item }
  }

  async function trim(keep?: string) {
    const max = getConfig().stickers.maxLibrary
    for (let guard = 0; !lifetime.signal.aborted && guard < 20; guard++) {
      const items = loadLibrary().items
      if (items.length <= max) return
      const out = pickEvict(keep ? items.filter(row => row.md5 !== keep) : items)
      if (!out) return
      log.info(`表情库满了（上限 ${max}），清掉一张不常用的：${out.name || out.md5.slice(0, 8)}`)
      await remove(out.md5, { remote: false })
    }
  }

  const sent = new Map<string, { md5: string; revision?: string; at: number }>()
  function lastSent(chatId: string) {
    const row = sent.get(chatId)
    if (!row || Date.now() - row.at >= 15 * 60_000) return ''
    return loadLibrary().items.some(i => i.md5 === row.md5 && i.revision === row.revision) ? row.md5 : ''
  }
  function markUsed(md5, chatId?: string) {
    const lib = loadLibrary()
    const it = lib.items.find((i) => i.md5 === md5)
    if (!it) return
    it.uses = (it.uses || 0) + 1
    it.lastUsed = Date.now()
    if (chatId) {
      sent.delete(chatId)
      sent.set(chatId, { md5, revision: it.revision, at: it.lastUsed })
      if (sent.size > 256) sent.delete(sent.keys().next().value)
    }
    saveLibrary(lib)
  }

  async function remove(md5, options: RemoveOptions = {}) {
    const result = await removeMany([md5], options)
    return { ...result, reason: result.ok ? undefined : result.message }
  }

  async function removeMany(md5s, { remote = true }: RemoveOptions = {}) {
    if (lifetime.signal.aborted) return { ok: false, removed: 0, message: '表情库已卸载' }
    const ids = new Set((Array.isArray(md5s) ? md5s : []).map(x => String(x || '').trim()).filter(Boolean))
    if (!ids.size) return { ok: false, removed: 0, message: '没选表情' }
    const lib = loadLibrary()
    const found = lib.items.filter(item => ids.has(item.md5))
    if (!found.length) return { ok: false, removed: 0, message: '表情已不在库里' }
    lib.items = lib.items.filter(item => !ids.has(item.md5))
    saveLibrary(lib)
    for (const item of found) {
      try {
        unlinkSync(stickerPath(item))
      } catch {}
      if (item.square) {
        try {
          unlinkSync(squarePath(item))
        } catch {}
      }
    }
    let remoteRemoved = 0, remoteFailed = 0, missingId = 0, unavailable = 0
    if (remote) {
      const account = source()
      for (const item of found) {
        if (!item.emojiId) {
          missingId++
          continue
        }
        if (lifetime.signal.aborted || !account?.remove || !account.active() ||
            !item.accountId || account.selfId !== item.accountId) {
          unavailable++
          continue
        }
        try {
          await account.remove(item.emojiId)
          remoteRemoved++
        } catch (error) {
          remoteFailed++
          log.warn('同步删除表情失败', error.message)
        }
      }
    }
    const remoteSkipped = missingId + unavailable
    const message = [
      `本地已删除 ${found.length} 张`,
      remoteRemoved && `平台收藏已删除 ${remoteRemoved} 张`,
      missingId && `${missingId} 张缺少收藏 ID，未同步`,
      unavailable && `${unavailable} 张因账号不匹配或平台不可用，未同步`,
      remoteFailed && `${remoteFailed} 张平台删除失败，请检查收藏`,
    ].filter(Boolean).join('，')
    const partial = remoteFailed + remoteSkipped > 0
    if (partial) log.warn(message)
    else log.info(message)
    return { ok: true, removed: found.length, partial, remoteRemoved, remoteSkipped, remoteFailed, message }
  }

  function rename(md5, name, tags) {
    return edit(md5, { name, tags })
  }

  function edit(md5: string, patch, expected?: string) {
    const lib = loadLibrary()
    const it = lib.items.find((i) => i.md5 === md5)
    if (!it || lifetime.signal.aborted) return { ok: false, message: '表情已移除或账号不可用' }
    if (expected !== undefined && expected !== (it.edited || it.revision || ''))
      return { ok: false, message: '这张表情已发生变化，请刷新后再改' }
    const clip = (value: string, n: number) =>
      Array.from(value.replace(/[<>\x00-\x1f]/g, ' ').trim()).slice(0, n).join('')
    const manual = new Set(protectedFields(it))
    let changed = false
    for (const [field, max] of Object.entries({ name: 12, description: 80, subject: 24, category: 12 })) {
      if (patch[field] === undefined) continue
      if (typeof patch[field] !== 'string') return { ok: false, message: '请输入文字' }
      it[field] = clip(patch[field], max)
      manual.add(field)
      changed = true
    }
    if (patch.tags !== undefined) {
      manual.add('tags')
      if (!Array.isArray(patch.tags) || patch.tags.some((v) => typeof v !== 'string'))
        return { ok: false, message: '标签应是文字数组' }
      it.tags = [...new Set(patch.tags.map(t => clip(t.replace(/^#/, ''), 8)).filter(Boolean))].slice(0, 5)
      changed = true
    }
    if (!changed) return { ok: false, message: '请指定要修改的内容' }
    it.manualFields = [...manual]
    it.edited = randomUUID()
    saveLibrary(lib)
    try {
      const key = createHash('sha256').update(readFileSync(stickerPath(it))).digest('hex')
      running.delete(key)
      labels.set(key, {
        name: it.description || it.name, subject: it.subject, category: it.category,
        tags: it.tags || [], manual: true, ...(it.subjects && { subjects: it.subjects }),
      })
    } catch (error) {
      log.warn('同步表情识别缓存失败', error.message)
    }
    if (patch.name !== undefined && it.emojiId)
      accountFor(it)?.rename?.(it.emojiId, it.name).catch(() => {})
    return { ok: true, item: displaySticker(it, stickerRule(getConfig())) }
  }

  async function correct(md5: string, hint: string, expected?: string, active = () => true) {
    const it = loadLibrary().items.find(row => row.md5 === md5)
    if (!it || lifetime.signal.aborted || !active()) return { ok: false, message: '表情或账号已不可用' }
    const revision = it.edited || it.revision || ''
    if (expected !== undefined && expected !== revision) return { ok: false, message: '请刷新后再改' }
    if (typeof hint !== 'string' || !hint.trim() || hint.length > 300)
      return { ok: false, message: '请填写 1 到 300 字的纠正说明' }
    const { name, description, subject, category, tags } = it
    const label = await caption(readFileSync(stickerPath(it)), JSON.stringify({
      原标记: { name, description, subject, category, tags }, 用户纠正: hint.trim()
    }), hint)
    if (label.gifFailed) return { ok: false, message: gifHint + '，原标注已保留' }
    if (!label.name || !active()) return { ok: false, message: '未能重新识别，原标注已保留，请检查视觉模型或手动编辑' }
    return edit(md5, { name: label.title || label.name, description: label.name, subject: label.subject,
      category: label.category, tags: label.tags }, revision)
  }

  function picture(md5: string, sending = false) {
    const item = loadLibrary().items.find((row) => row.md5 === md5)
    if (!item || !existsSync(stickerPath(item))) return null
    if (sending && item.square) {
      try {
        const bytes = readFileSync(squarePath(item))
        const size = imageSize(bytes)
        if (mimeOf(bytes) === 'image/png' && size.width > 0 && size.width === size.height &&
            size.width <= 2048 && bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND')
          return { bytes, type: 'image/png' }
      } catch {
        // The derived copy is optional. The original remains authoritative.
      }
    }
    const bytes = readFileSync(stickerPath(item))
    const type = mimeOf(bytes)
    return type.startsWith('image/') ? { bytes, type } : null
  }
  function elementFor(item): Element | null {
    const img = picture(item.md5, true)
    if (!img) return null
    return h.image('data:' + img.type + ';base64,' + img.bytes.toString('base64'), {
      ...(img.type === 'image/gif' ? {} : { ...source()?.attributes?.(item), ...item.metadata }),
      sticker: true,
      alt: '[' + (item.name || '表情') + ']',
    })
  }

  return {
    importFavorites,
    importStatus,
    labels,
    recognize,
    available,
    collect,
    reserveCollection,
    addFromBuffer,
    remove,
    removeMany,
    rename,
    edit,
    correct,
    elementFor,
    preview,
    picture,
    stickerPath,
    markUsed,
    lastSent,
    trim,
    captionLibrary,
    captionStatus,
    captionCancel,
    captionTargets,
    dispose,
    library,
    ...naming,
    match: (q) => {
      const items = library().items
      if (String(q).startsWith('id:')) return items.find((it) => it.md5 === q.slice(3)) ?? null

      const names = items.filter((item) => item.name && item.name === q)
      const matches = names.length ? names : items.filter((item) => matchSticker([item], q))
      return matches.length === 1 ? matches[0] : null
    },
    pickForReply: (t) => {
      const pick = pickForReply(library().items, t)
      if (!pick || (pick.md5 && pick.file && existsSync(stickerPath(pick)))) return pick
      return pickForReply(available(), t)
    },
  }
}
