import { readSticker } from '../../../src/core/message/media/sticker.ts'
import { stickerLabel } from '../../../src/core/message/media/sticker-label.ts'
import { h } from 'aurabot'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import { canSeeImages } from '../../../src/core/llm/index.ts'
import { gifHint } from './recognition.ts'
import { applyCaption, stickerRule } from './naming.ts'

interface CaptionOptions {
  md5s?: string[]
  batch?: string
  all?: boolean
  limit?: number
}

type ImportOptions = { limit?: number; deferLabel?: boolean }

export function createLibraryJobs({
  getConfig, source, addFromBuffer, log, captionModelOf, loadLibrary, lifetime, running,
  stickerPath, dsh, recognize, saveLibrary, accountFor, library,
}) {
  let importing = null
  let progress = { id: '', running: false, total: 0, done: 0, existed: 0, failed: 0, added: 0, message: '' }
  function pendingItem(item, id: string) {
    return item.importBatch === id && !item.edited && existsSync(stickerPath(item))
  }
  function importStatus(lib = loadLibrary()) {
    // id 供接入引导跟踪本次任务，pendingId 只在首张新图落盘后切换。
    const saved = lib.importBatch
    const pendingId = saved && saved.selfId === source()?.selfId ? saved.id : ''
    const pending = pendingId ? lib.items.filter(item => pendingItem(item, pendingId)).length : 0
    return { ...progress, id: progress.id || pendingId, pendingId, pending }
  }
  async function importFavorites({ limit = getConfig().stickers.maxLibrary, deferLabel = false }: ImportOptions = {}) {
    if (importing) return importing
    const account = source()
    const current = () => !lifetime.signal.aborted && account?.active() && source()?.selfId === account.selfId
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
      for (const entry of urls) {
        if (!current()) return { ok: false, message: '接收账号已改变' }
        try {
          const url = typeof entry === 'string' ? entry : entry.url
          const buf = await readSticker(h.image(url), fileLimitBytes(getConfig()), account, {
            cache: false,
          })
          if (!current()) return { ok: false, message: '接收账号已改变' }
          const emojiId = typeof entry === 'string' ? undefined : entry.emojiId
          const r = await addFromBuffer(buf, {
            from: 'chat', upload: false, deferLabel,
            favorite: { id: progress.id, selfId: account.selfId, emojiId },
          })
          if (r.existed) existed++
          else if (r.ok && r.item) added++
          else throw Error(r.reason || '无法保存表情')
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
      if (!result.ok) Object.assign(progress, { error: true })
      return result
    }).finally(() => {
      progress.running = false
      importing = null
    })
    return importing
  }

  let captionJob = null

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
      changed: completed.size ? library().items.filter(item => completed.has(item.md5)) : [],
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
    if (lifetime.signal.aborted) return { ok: false, message: '模块重载了，重新打开面板再试' }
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
    if (lifetime.signal.aborted || captionJob?.running) return { ok: false, message: '请等待当前任务结束' }
    if (batch !== undefined && (!batch || progress.running || importStatus().pendingId !== batch))
      return { ok: false, message: '导入批次已变化，请刷新' }
    if (md5s !== undefined && (!Array.isArray(md5s) || !md5s.length || md5s.some(id => typeof id !== 'string')))
      return { ok: false, message: '请先选择要重做的表情' }
    const selected = md5s && new Set(md5s)
    if (selected || batch) all = true
    let queue = captionTargets({ all }).filter(i =>
      (!selected || selected.has(i.md5)) && (!batch || (i.importBatch === batch && !i.edited)),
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
    const rule = stickerRule(getConfig())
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
        const label = await recognize(buf, it.summary || '', true, rule ?? null)
        const { name, noVision, gifFailed } = label
        if (job.cancel || lifetime.signal.aborted) break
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
        // 只为本次新导入的素材自动启用人格命名。已有素材通过预览确认。
        const currentRule = stickerRule(getConfig())
        applyCaption(cur, label, all,
          batch && JSON.stringify(currentRule) === JSON.stringify(rule) ? rule : undefined)
        cur.edited = randomUUID()
        saveLibrary(l)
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
    importFavorites, importStatus, captionStatus, captionCancel,
    captionTargets, captionLibrary, dispose,
  }
}
