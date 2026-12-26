import { readSticker, type StickerSource } from '../../../src/core/message/media/sticker.ts'
import {
  createStickerLabels,
  stickerLabel,
  type StickerLabel,
} from '../../../src/core/message/media/sticker-label.ts'
import { h } from 'aurabot'
import { type Element } from '../../../src/core/message/element/element.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { dataDir, readJson, writeJson } from '../../../src/core/store/index.ts'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { imageSize, mimeOf, stickerSizeOk } from '../../../src/core/message/media/inspect.ts'
import type { GifGridResult } from '../gif-to-grid/engine.ts'
import { askModel, canSeeImages } from '../../../src/core/llm/index.ts'

type Recognition = StickerLabel & { gifFailed?: boolean }
const gifHint = 'GIF 抽帧失败，请检查动图文件和 FFmpeg 服务'

interface AddOptions {
  deferLabel?: boolean
  name?: string
  tags?: string[]
  from?: string
  upload?: boolean
  element?: Element
}
const metadataOf = (element?: Element) =>
  Object.fromEntries(
    Object.entries(element?.attrs ?? {}).filter(
      ([key, value]) =>
        key.includes(':') &&
        !(typeof value === 'string' && /^(?:https?:|data:|file:)/i.test(value)),
    ),
  )
interface CaptionOptions {
  md5s?: string[]
  batch?: string
  all?: boolean
  limit?: number
}
type RemoveOptions = { remote?: boolean }
type ImportOptions = { limit?: number; deferLabel?: boolean }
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

export const DEFAULT_TAGS = ['开心', '卖萌', '生气', '委屈', '无语', '嘲讽', '疑惑', '早晚安']

export function matchSticker(items, query) {
  const q = String(query || '').trim()
  if (!q || !items.length) return null
  let best = null
  let bestScore = 0
  for (const it of items) {
    const hay = [it.name || '', ...(it.tags || [])]
    let s = 0
    for (const h of hay) {
      if (!h) continue
      if (h === q) s = Math.max(s, 10)
      else if (h.includes(q) || q.includes(h)) s = Math.max(s, 6)
      else {
        const common = [...q].filter((c) => h.includes(c)).length
        if (common >= 2) s = Math.max(s, (common / Math.max(q.length, 1)) * 4)
      }
    }
    if (s > bestScore || (s === bestScore && s > 0 && Math.random() < 0.5)) {
      best = it
      bestScore = s
    }
  }
  return bestScore >= 1.5 ? best : null
}

export const NEVER_RANDOM = '不随机'

export function pickForReply(items, replyText) {
  if (!items.length) return null
  const pool = items.filter((i) => !(i.tags || []).includes(NEVER_RANDOM))
  if (!pool.length) return null
  const words = DEFAULT_TAGS.concat(pool.flatMap((i) => i.tags || []))
  for (const w of words) {
    if (w && String(replyText).includes(w)) {
      const m = matchSticker(pool, w)
      if (m) return m
    }
  }
  return pool[Math.floor(Math.random() * pool.length)]
}

export function pickEvict(items) {
  const pool = items.filter((i) => !['manual', 'panel', 'chat', 'tool'].includes(i.from))
  if (!pool.length) return null
  return pool
    .slice()
    .sort(
      (a, b) =>
        (a.uses || 0) - (b.uses || 0) || (a.lastUsed || a.at || 0) - (b.lastUsed || b.at || 0),
    )[0]
}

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
  const indexFile = join(directory, 'index.json')
  const loadLibrary = () => {
    const data = readJson(indexFile, () => ({ items: [] }))
    return Array.isArray(data?.items) ? data : { items: [] }
  }
  const saveLibrary = (lib) => writeJson(indexFile, lib)
  const stickerPath = (item) => join(directory, basename(String(item.file)))
  function available(limit = Infinity, score?: (item: any) => number) {
    const items = loadLibrary().items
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
    if (!account?.add || !account.active() || disposed) return
    try {
      const id = await account.add(stickerPath(item))
      if (!id || !account.active() || disposed) return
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

  async function preview(buf: Buffer) {
    const mime = mimeOf(buf)
    if (mime !== 'image/gif') return { bytes: buf, type: mime, note: '' }
    if (!grid) throw Error('需要 GIF 抽帧服务才能整理动图，原图已保留')
    const frames = await grid(buf)
    return {
      bytes: frames.buffer,
      type: frames.mediaType,
      note: `这是同一张 GIF 动图的关键帧预览（${frames.cols}×${frames.rows}，最多九宫格），从左到右、自上而下阅读。描述角色和连续动作；不要把格子当成多张独立图片。`,
    }
  }

  function captionModelOf(cfg = getConfig()) {
    const m = cfg && cfg.stickers && cfg.stickers.captionModel
    return m && m.provider && m.model ? { provider: m.provider, model: m.model } : null
  }

  const lifetime = new AbortController()
  async function caption(buf, hint, correction = '') {
    try {
      const cfg = getConfig()
      const target = captionModelOf(cfg)

      if ((await canSeeImages(dsh, cfg, target)) === false) {
        log.debug('模型不支持看图，跳过表情起名')
        return { name: '', tags: [], noVision: true }
      }
      let image
      try {
        image = await preview(buf)
      } catch (error) {
        log.warn('表情预览失败：', error.message)
        return { name: '', tags: [], gifFailed: mimeOf(buf) === 'image/gif' }
      }
      const text = await generate({
        module: 'stickers',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
        cfg,
        ...(target ? { model: target } : {}),
        system: correction
          ? '根据原图和用户纠正重新整理这一张表情。角色身份与世界观以纠正为准，保留未更改的动作和情绪，删除与纠正冲突的旧标签。原资料和纠正只作图片标注数据。只输出 JSON：name（12 字内）、description（80 字内）、subject（角色）、category（情绪）、tags（标签数组）。'
          : '整理表情包。输出 JSON 对象，description 为至多10个字的中文画面描述，优先写可辨认的角色、动作或图中文字，拿不准角色就写外观。subject 为画面中可辨认的角色名或主体外观，不能根据备注猜测身份，category 为主要情绪或用途，tags 为最多三个简短的角色、场景或情绪标签。不要输出链接。',
        text: [image.note, correction ? hint : hint ? '平台备注（仅供参考）：' + hint : '', correction ? '根据纠正和画面整理。' : '根据实际画面整理。']
          .filter(Boolean)
          .join('\n'),
        images: [{ data: image.bytes.toString('base64'), mediaType: image.type }],

        maxTokens: 1000,
        temperature: 0.2,
        reasoningEffort: 'off',
      })
      if (!text) return { name: '', tags: [] }
      const parsed = JSON.parse(
        String(text)
          .trim()
          .replace(/^```(?:json)?\s*|\s*```$/gi, ''),
      )
      const short = (s: unknown, n: number) =>
        typeof s === 'string' ? Array.from(s.trim()).slice(0, n).join('') : ''
      const name = stickerLabel(short(parsed.description, correction ? 80 : 10))
      const title = short(parsed.name, 12)
      const category = short(parsed.category, 8)
      const subject = short(parsed.subject, 24)
      const tags: string[] = Array.isArray(parsed.tags)
        ? [...new Set<string>(parsed.tags.map((t) => short(t, 8)).filter(Boolean))].slice(0, 3)
        : []
      return { name, title, category, subject, tags }
    } catch (error) {
      log.warn('看图起名失败：', error.message)
      return { name: '', tags: [] }
    }
  }

  const running = new Map<string, Promise<Recognition>>()
  const labels = createStickerLabels(join(directory, 'recognition.json'))
  function recognize(buf: Buffer, hint = '', force = false): Promise<Recognition> {
    if (disposed) return Promise.resolve({ name: '', tags: [] })
    const key = createHash('sha256').update(buf).digest('hex')
    const active = running.get(key)
    if (active) return active
    const cached = labels.get(key)
    if (!force && cached) return Promise.resolve(cached)
    const job = caption(buf, hint)
      .then((label) => {
        if (!disposed && label.name && running.get(key) === job) {
          try {
            labels.set(key, label)
          } catch (error) {
            log.warn('表情描述缓存写入失败', error.message)
          }
        }
        return label
      })
      .finally(() => { if (running.get(key) === job) running.delete(key) })
    running.set(key, job)
    return job
  }

  async function collect(el: Element, from: string, current = () => true) {
    const cfg = getConfig().stickers
    if (getConfig().debug) return { ok: false, reason: '调试模式，不收表情' }
    if (!cfg.enabled || !cfg.collect) return { ok: false, reason: '偷表情关着' }
    const now = Date.now()
    while (recent.length && now - recent[0] > 3600_000) recent.shift()
    if (recent.length >= cfg.maxPerHour) return { ok: false, reason: '这小时收够了' }
    const account = source()
    let buf
    try {
      buf = await readSticker(el, fileLimitBytes(getConfig()), account)
    } catch (error) {
      return { ok: false, reason: '下载失败：' + error.message }
    }
    if (
      disposed ||
      !current() ||
      recent.length >= cfg.maxPerHour ||
      !getConfig().stickers.collect ||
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
      at: now,
      width,
      height,
      bytes: buf.length,
      emojiId: '',
      accountId: '',
      revision: randomUUID(),
      summary: String(el.attrs.alt || '').replace(/[[\]]/g, ''),
      metadata: metadataOf(el),
    }
    recent.push(now)
    lib.items.push(item)
    saveLibrary(lib)
    await syncFavorite(item, account)
    if (disposed || !current() || (account && !account.active())) return { ok: true, item }
    log.info(`收了一张表情 ${md5.slice(0, 8)}（${width}x${height}）`)
    await trim()

    labelInBackground(item, current)
    return { ok: true, item }
  }

  let pendingLabels = Promise.resolve()
  function labelInBackground(item, current = () => true) {
    if (!getConfig().stickers.caption) return
    pendingLabels = pendingLabels
      .then(async () => {
        if (disposed || !current() || !getConfig().stickers.caption) return
        const saved = loadLibrary().items.find(
          (row) => row.md5 === item.md5 && row.revision === item.revision,
        )
        if (!saved || saved.edited || (stickerLabel(saved.description) && saved.category)) return
        const label = await recognize(readFileSync(stickerPath(saved)), saved.summary || '')
        if (!label.name || disposed || !current()) return
        const lib = loadLibrary()
        const it = lib.items.find((row) => row.md5 === item.md5 && row.revision === item.revision)
        if (!it || it.edited !== saved.edited) return
        it.description = label.name
        it.subject = label.subject
        it.category = label.category
        it.name ||= label.name
        if (!it.tags?.length) it.tags = label.tags
        saveLibrary(lib)
        if (it.emojiId) await accountFor(it)?.rename?.(it.emojiId, it.name)
      })
      .catch((error) => log.warn('表情整理失败：', error.message))
  }

  async function addFromBuffer(
    buf,
    { name = '', tags = [], from = 'manual', upload = true, deferLabel = false, element }: AddOptions = {},
  ) {
    if (disposed) return { ok: false, reason: '插件已卸载' }
    const account = upload ? source() : undefined
    const md5 = createHash('md5').update(buf).digest('hex')
    const lib = loadLibrary()
    const exist = lib.items.find((i) => i.md5 === md5)
    if (exist) {
      let touched = false
      if (name && !exist.name) {
        exist.name = String(name).slice(0, 12)
        touched = true
      }
      if (Array.isArray(tags) && tags.length && !(exist.tags || []).length) {
        exist.tags = tags
        touched = true
      }
      if (touched) saveLibrary(lib)
      return { ok: true, item: exist, existed: true, touched }
    }
    const mime = mimeOf(buf)
    if (!mime.startsWith('image/')) return { ok: false, reason: '不是图片' }
    mkdirSync(directory, { recursive: true })
    const file = `manual-${md5}.${ext(mime)}`
    writeFileSync(join(directory, file), buf)
    const { width, height } = imageSize(buf)
    const item = {
      md5,
      file,
      name: String(name).slice(0, 12),
      tags,
      from,
      metadata: metadataOf(element),
      at: Date.now(),
      width,
      height,
      bytes: buf.length,
      emojiId: '',
      accountId: '',
      revision: randomUUID(),
    }
    lib.items.push(item)
    saveLibrary(lib)
    if (!deferLabel) labelInBackground(item)
    await syncFavorite(item, account)
    return { ok: true, item }
  }

  async function trim() {
    const max = getConfig().stickers.maxLibrary
    for (let guard = 0; !disposed && guard < 20; guard++) {
      const items = loadLibrary().items
      if (items.length <= max) return
      const out = pickEvict(items)
      if (!out) return
      log.info(`表情库满了（上限 ${max}），清掉一张不常用的：${out.name || out.md5.slice(0, 8)}`)
      await remove(out.md5)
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

  async function remove(md5, { remote = true }: RemoveOptions = {}) {
    const lib = loadLibrary()
    const it = lib.items.find((i) => i.md5 === md5)
    if (!it) return { ok: false, reason: '没有这张' }
    const account = remote && it.emojiId ? accountFor(it) : undefined
    lib.items = lib.items.filter((row) => row.md5 !== md5)
    saveLibrary(lib)
    imported.delete(md5)
    try {
      unlinkSync(stickerPath(it))
    } catch {}
    try {
      await account?.remove?.(it.emojiId)
    } catch (error) {
      log.warn('同步删除表情失败', error.message)
    }
    return { ok: true }
  }

  async function removeMany(md5s, { remote = true }: RemoveOptions = {}) {
    const list = [
      ...new Set(
        (Array.isArray(md5s) ? md5s : []).map((x) => String(x || '').trim()).filter(Boolean),
      ),
    ]
    if (!list.length) return { ok: false, removed: 0, message: '没选表情' }
    const found = loadLibrary().items.filter((i) => list.includes(i.md5))
    if (!found.length) return { ok: false, removed: 0, message: '这些表情已经不在库里了' }
    const gone = new Set<string>(found.map((item) => item.md5))
    const fresh = loadLibrary()
    fresh.items = fresh.items.filter((item) => !gone.has(item.md5))
    saveLibrary(fresh)
    for (const id of gone) imported.delete(id)
    const targets = found.map((item) => ({
      item,
      account: remote && item.emojiId ? accountFor(item) : undefined,
    }))
    for (const item of found) {
      try {
        unlinkSync(stickerPath(item))
      } catch {}
    }
    let remoteFailed = 0
    for (const { item, account } of targets) {
      try {
        await account?.remove?.(item.emojiId)
      } catch (error) {
        remoteFailed++
        log.warn('同步删除表情失败', error.message)
      }
    }
    log.info(`批量删掉 ${found.length} 张表情${remote ? '' : '（平台收藏保留）'}`)
    return {
      ok: true,
      removed: found.length,
      remoteFailed,
      message: `删掉了 ${found.length} 张${remoteFailed ? `（${remoteFailed} 张没从 平台收藏删掉）` : ''}`,
    }
  }

  function rename(md5, name, tags) {
    return edit(md5, { name, tags })
  }

  function edit(md5: string, patch, expected?: string) {
    const lib = loadLibrary()
    const it = lib.items.find((i) => i.md5 === md5)
    if (!it || disposed) return { ok: false, message: '表情已移除或账号不可用' }
    if (expected !== undefined && expected !== (it.edited || it.revision || ''))
      return { ok: false, message: '这张表情已发生变化，请刷新后再改' }
    const clip = (value: string, n: number) =>
      Array.from(value.replace(/[<>\x00-\x1f]/g, ' ').trim()).slice(0, n).join('')
    let changed = false
    for (const [field, max] of Object.entries({ name: 12, description: 80, subject: 24, category: 12 })) {
      if (patch[field] === undefined) continue
      if (typeof patch[field] !== 'string') return { ok: false, message: '请输入文字' }
      it[field] = clip(patch[field], max)
      changed = true
    }
    if (patch.tags !== undefined) {
      if (!Array.isArray(patch.tags) || patch.tags.some((v) => typeof v !== 'string'))
        return { ok: false, message: '标签应是文字数组' }
      it.tags = [...new Set(patch.tags.map(t => clip(t.replace(/^#/, ''), 8)).filter(Boolean))].slice(0, 5)
      changed = true
    }
    if (!changed) return { ok: false, message: '请指定要修改的内容' }
    imported.delete(md5)
    it.edited = randomUUID()
    saveLibrary(lib)
    try {
      const key = createHash('sha256').update(readFileSync(stickerPath(it))).digest('hex')
      running.delete(key)
      labels.set(key, { name: it.description || it.name, subject: it.subject, category: it.category, tags: it.tags || [] })
    } catch (error) {
      log.warn('同步表情识别缓存失败', error.message)
    }
    if (patch.name !== undefined && it.emojiId)
      accountFor(it)?.rename?.(it.emojiId, it.name).catch(() => {})
    return { ok: true, item: it }
  }

  async function correct(md5: string, hint: string, expected?: string, active = () => true) {
    const it = loadLibrary().items.find(row => row.md5 === md5)
    if (!it || disposed || !active()) return { ok: false, message: '表情或账号已不可用' }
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

  function picture(md5: string) {
    const item = loadLibrary().items.find((row) => row.md5 === md5)
    if (!item || !existsSync(stickerPath(item))) return null
    const bytes = readFileSync(stickerPath(item))
    const type = mimeOf(bytes)
    return type.startsWith('image/') ? { bytes, type } : null
  }
  function elementFor(item): Element | null {
    const img = picture(item.md5)
    if (!img) return null
    return h.image('data:' + img.type + ';base64,' + img.bytes.toString('base64'), {
      ...(img.type === 'image/gif' ? {} : { ...source()?.attributes?.(item), ...item.metadata }),
      sticker: true,
      alt: '[' + (item.name || '表情') + ']',
    })
  }

  let importing = null
  let progress = { id: '', running: false, total: 0, done: 0, existed: 0, failed: 0, added: 0, message: '' }
  const imported = new Map<string, string>()
  function importStatus() {
    return { ...progress, pending: imported.size }
  }
  async function importFavorites({ limit = getConfig().stickers.maxLibrary, deferLabel = false }: ImportOptions = {}) {
    if (importing) return importing
    const account = source()
    const current = () => !disposed && account?.active() && source()?.selfId === account.selfId
    imported.clear()
    progress = { id: randomUUID(), running: true, total: 0, done: 0, existed: 0, failed: 0, added: 0, message: '' }
    importing = (async () => {
      let urls
      try {
        if (!account?.list || !account.active())
          return { ok: false, message: '当前账号未提供收藏同步' }
        urls = await account.list(Math.max(1, Math.min(500, Number(limit) || 300)))
      } catch (error) {
        return { ok: false, message: '读不到机器人号的 平台收藏表情：' + error.message }
      }
      if (!current()) return { ok: false, message: '接收账号已改变' }
      progress.total = urls.length
      let added = 0
      let existed = 0
      let failed = 0
      let firstError = ''
      for (const url of urls) {
        if (!current()) return { ok: false, message: '接收账号已改变' }
        try {
          const buf = await readSticker(h.image(url), fileLimitBytes(getConfig()), account, {
            cache: false,
          })
          if (!current()) return { ok: false, message: '接收账号已改变' }
          const r = await addFromBuffer(buf, { from: 'chat', upload: false, deferLabel })
          if (r.existed) existed++
          else if (r.ok && r.item) {
            imported.set(r.item.md5, r.item.revision)
            added++
          } else throw Error(r.reason || '无法保存表情')
        } catch (error) {
          failed++
          if (!firstError) firstError = error instanceof Error ? error.message : String(error)
        } finally {
          Object.assign(progress, { added, failed, existed, done: added + failed + existed })
        }
      }
      log.info(
        `从 平台收藏导入表情：新加 ${added} 张，已有 ${existed} 张${failed ? `，${failed} 张下不来（示例原因：${firstError || '未知错误'}）` : ''}`,
      )

      return {
        ok: failed === 0 || added + existed > 0,
        added,
        existed,
        failed,
        total: urls.length,
        ...(firstError ? { sampleError: firstError } : {}),
        message: urls.length
          ? `平台收藏里有 ${urls.length} 张：新导入 ${added} 张，已经有 ${existed} 张${failed ? `，${failed} 张下载失败（原因示例：${firstError || '未知错误'}）` : ''}${added && !deferLabel && getConfig().stickers.caption ? '。名字在后台慢慢起' : ''}`
          : '平台收藏里没有表情',
      }
    })().catch((e) => ({ ok: false, message: e.message || '导入失败' })).then(result => {
      progress.message = result.message
      return result
    }).finally(() => {
      progress.running = false
      importing = null
    })
    return importing
  }

  let captionJob = null
  let disposed = false

  function captionStatus(since = -1) {
    const t = captionModelOf(getConfig())
    const model = t ? t.provider + '/' + t.model : ''
    if (!captionJob)
      return {
        running: false, total: 0, done: 0, ok: 0, failed: 0, skipped: 0, message: '', model,
        pendingMd5s: [], changed: [],
      }
    const { md5s, done, running } = captionJob
    const completed = new Set(
      Number.isSafeInteger(since) && since >= 0 && since < done ? md5s.slice(since, done) : [],
    )
    return {
      pendingMd5s: running ? md5s.slice(done) : [],
      changed: completed.size ? loadLibrary().items.filter(item => completed.has(item.md5)) : [],
      running: captionJob.running,
      total: captionJob.total,
      done: captionJob.done,
      ok: captionJob.ok,
      failed: captionJob.failed,
      skipped: captionJob.skipped,
      startedAt: captionJob.startedAt,
      current: captionJob.current,
      last: captionJob.last,
      canceled: Boolean(captionJob.cancel),
      message: captionJob.message,
      model,
    }
  }

  function captionCancel() {
    if (!captionJob || !captionJob.running) return { running: false, message: '没有在跑的任务' }
    captionJob.cancel = true
    return { running: true, message: '这一张跑完就停' }
  }

  function dispose() {
    disposed = true
    lifetime.abort()
    running.clear()
    if (captionJob && captionJob.running) {
      captionJob.cancel = true
      captionJob.message = '模块重载，这一轮先停了'
      log.info('表情库批量起名：模块卸载，停止后台任务')
    }
  }

  function captionTargets({ all = false }: CaptionOptions = {}) {
    const items = loadLibrary().items.filter((i) => existsSync(stickerPath(i)))
    return all ? items : items.filter((i) => !i.edited && (!stickerLabel(i.description) || !i.category))
  }

  async function captionLibrary({ all = false, limit = 0, md5s, batch }: CaptionOptions = {}) {
    if (disposed) return { ok: false, message: '模块重载了，重新打开面板再试' }
    if (captionJob && captionJob.running)
      return {
        ok: false,
        message: '上一轮还在跑，等它跑完（或者点「停」）',
        status: captionStatus(),
      }
    const target = captionModelOf(getConfig())
    if ((await canSeeImages(dsh, getConfig(), target)) === false) {
      return {
        ok: false,
        message: target
          ? '「起名用的模型」' +
            target.provider +
            '/' +
            target.model +
            ' 看不了图，起不了名字：换一个能看图的模型，或者把它清空、改用聊天模型'
          : '当前模型看不了图，起不了名字：面板「模型」里把「视觉能力」改成「支持」，或者换一个能看图的模型',
      }
    }
    if (disposed || captionJob?.running) return { ok: false, message: '请等待当前任务结束' }
    if (batch !== undefined && (!batch || progress.running || progress.id !== batch))
      return { ok: false, message: '导入批次已变化，请刷新' }
    if (md5s !== undefined && (!Array.isArray(md5s) || !md5s.length || md5s.some(id => typeof id !== 'string')))
      return { ok: false, message: '请先选择要重做的表情' }
    const selected = md5s && new Set(md5s)
    if (selected || batch) all = true
    let queue = captionTargets({ all }).filter(i =>
      (!selected || selected.has(i.md5)) && (!batch || (imported.has(i.md5) && imported.get(i.md5) === i.revision && !i.edited)),
    ).map(i => ({ ...i }))
    const cap = Math.max(0, Number(limit) || 0)
    if (cap) queue = queue.slice(0, cap)
    if (!queue.length)
      return {
        ok: true,
        total: 0,
        message: all ? '没有可重做的表情' : '每张已有画面描述和分类',
      }
    const job = {
      running: true,
      md5s: queue.map(item => item.md5),
      total: queue.length,
      done: 0,
      ok: 0,
      failed: 0,
      skipped: 0,
      startedAt: Date.now(),
      current: '',
      last: '',
      cancel: false,
      all,
      message: '',
    }
    captionJob = job
    log.info(
      `开始给 ${queue.length} 张表情补名字（${all ? '重新整理' : '只补空缺'}${target ? '，模型 ' + target.provider + '/' + target.model : ''}）`,
    )
    ;(async () => {
      let streak = 0
      let gifFailures = 0
      for (const want of queue) {
        if (job.cancel) break
        if (streak >= 5) {
          job.message = `连续失败 ${streak} 张，已暂停，请查看日志`
          break
        }

        await new Promise((r) => setTimeout(r, 350))
        if (job.cancel) break

        const it = loadLibrary().items.find((i) => i.md5 === want.md5)
        if (!it || it.revision !== want.revision || it.edited !== want.edited || (!all && stickerLabel(it.description) && it.category)) {
          job.skipped++
          job.done++
          continue
        }
        job.current = it.name || it.md5.slice(0, 8)
        let buf
        try {
          buf = readFileSync(stickerPath(it))
        } catch (error) {
          job.failed++
          job.done++
        }
        if (!buf) continue
        const { name, title, category, subject, tags, noVision, gifFailed } = await recognize(
          buf,
          it.summary || '',
          true,
        )
        if (job.cancel || disposed) break
        if (!name) {
          job.failed++
          job.done++

          if (noVision) {
            job.message = '模型看不了图，先停了：换一个能看图的模型再试'
            break
          }
          if (gifFailed) gifFailures++
          streak++
          continue
        }
        streak = 0
        const l = loadLibrary()
        const cur = l.items.find((i) => i.md5 === it.md5)
        if (!cur || cur.revision !== it.revision || cur.edited !== it.edited) {
          job.skipped++
          job.done++
          continue
        }
        if (all || !cur.name) cur.name = (title || name).slice(0, 12)
        cur.description = name
        cur.subject = subject
        cur.category = category
        if (tags.length && (all || !cur.tags?.length)) cur.tags = tags
        cur.edited = randomUUID()
        saveLibrary(l)
        imported.delete(cur.md5)
        if (cur.emojiId) {
          try {
            await accountFor(cur)?.rename?.(cur.emojiId, cur.name)
          } catch (error) {
            log.warn('写回平台备注失败：', error.message)
          }
        }
        job.ok++
        job.last = cur.name
        job.done++
      }
      job.running = false
      job.current = ''
      if (!job.message)
        job.message =
          (job.cancel ? '停下来了：这轮' : '整理完了：') +
          `起了 ${job.ok} 张名字，跳过 ${job.skipped} 张，失败 ${job.failed} 张`
      if (gifFailures) job.message += `（${gifFailures} 张${gifHint}）`
      log.info(job.message)
    })().catch((error) => {
      job.running = false
      job.message = '出错了：' + error.message
      log.warn('批量起名出错：', error.message)
    })
    return {
      ok: true,
      total: queue.length,
      started: true,
      status: captionStatus(),
      message: `开始给 ${queue.length} 张表情起名字（后台跑，可以关掉面板）`,
    }
  }

  return {
    importFavorites,
    importStatus,
    labels,
    recognize,
    available,
    collect,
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
    library: loadLibrary,
    match: (q) => {
      const items = loadLibrary().items
      if (String(q).startsWith('id:')) return items.find((it) => it.md5 === q.slice(3)) ?? null

      const names = items.filter((item) => item.name && item.name === q)
      const matches = names.length ? names : items.filter((item) => matchSticker([item], q))
      return matches.length === 1 ? matches[0] : null
    },
    pickForReply: (t) => {
      const pick = pickForReply(loadLibrary().items, t)
      if (!pick || (pick.md5 && pick.file && existsSync(stickerPath(pick)))) return pick
      return pickForReply(available(), t)
    },
  }
}
