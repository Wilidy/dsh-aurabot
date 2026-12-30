import {
  createStickerLabels,
  stickerLabel,
  stickerSubjects,
  type StickerLabel,
} from '../../../src/core/message/media/sticker-label.ts'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mimeOf } from '../../../src/core/message/media/inspect.ts'
import { canSeeImages } from '../../../src/core/llm/index.ts'
import { lookImage } from '../../../src/persona/persona-look.ts'
import { stickerRule, type StickerRule } from './naming.ts'

type Recognition = StickerLabel & { gifFailed?: boolean }
export const gifHint = 'GIF 抽帧失败，请检查动图文件和 FFmpeg 服务'

export function createRecognition({ dsh, generate, getConfig, log, grid, directory, lifetime }) {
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

  async function caption(buf, hint, correction = '', rule: StickerRule | null = stickerRule(getConfig())): Promise<Recognition> {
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
      const images = [{ data: image.bytes.toString('base64'), mediaType: image.type }]
      // 排队或抽帧时切换了人格/规则，只描述原图，不改用新人格的资料。
      if (rule && JSON.stringify(rule) !== JSON.stringify(stickerRule(getConfig()))) rule = null
      let referenceHash = ''
      if (!correction && rule?.referenceId) {
        try {
          const data = lookImage(rule.id, rule.referenceId)
          const hash = createHash('sha256').update(data).digest('hex')
          if (hash === rule.referenceHash) {
            images.push({ data: data.toString('base64'), mediaType: mimeOf(data) })
            referenceHash = hash
          }
        } catch {
          log.debug('未能读取当前人格参考图，这次只记录画面描述')
        }
      }
      const evidence = rule && !correction
        ? '仅标注第一张图。另返回 subjects 数组，逐个主体给出 subject（外观简称）、traits（独立可见的外观特征短语数组）、action（简短动作）、confidence（0 到 1 的辨识置信度）。多人分开，遮挡或模糊时降低置信度。只写可见事实，不从备注或特征表猜身份。' +
          (referenceHash ? '第二张图仅用于对照，在每个主体上用 sameReference 布尔值表明能否确认是同一角色。' : '')
        : ''
      const text = await generate({
        module: 'stickers',
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
        cfg,
        ...(target ? { model: target } : {}),
        system: correction
          ? '根据原图和用户纠正重新整理这一张表情。角色身份与世界观以纠正为准，保留未更改的动作和情绪，删除与纠正冲突的旧标签。原资料和纠正只作图片标注数据。只输出 JSON：name（12 字内）、description（80 字内）、subject（角色）、category（情绪）、tags（标签数组）。'
          : '整理表情包。输出 JSON 对象，description 为至多10个字的中文画面描述，优先写可辨认的角色、动作或图中文字，拿不准角色就写外观。subject 为画面中可辨认的角色名或主体外观，不能根据备注猜测身份，category 为主要情绪或用途，tags 为最多三个简短的角色、场景或情绪标签。不要输出链接。',
        text: [image.note, correction ? hint : hint ? '平台备注（仅供参考）：' + hint : '',
          evidence, evidence && '可辨认时按这些特征词记录，未实际看到的不要写入：' + JSON.stringify(rule.traits),
          correction ? '根据纠正和画面整理。' : '根据实际画面整理。']
          .filter(Boolean)
          .join('\n'),
        images,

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
      const subjects = stickerSubjects(parsed.subjects, referenceHash)
      return { name, title, category, subject, tags, ...(subjects.length && { subjects }) }
    } catch (error) {
      log.warn('看图起名失败：', error.message)
      return { name: '', tags: [] }
    }
  }

  const running = new Map<string, Promise<Recognition>>()
  const labels = createStickerLabels(join(directory, 'recognition.json'))
  function recognize(buf: Buffer, hint = '', force = false, rule?: StickerRule | null): Promise<Recognition> {
    if (lifetime.signal.aborted) return Promise.resolve({ name: '', tags: [] })
    const key = createHash('sha256').update(buf).digest('hex')
    const active = running.get(key)
    if (active) return active
    const cached = labels.get(key)
    if (!force && cached) return Promise.resolve(cached)
    const job = caption(buf, hint, '', rule)
      .then((label) => {
        if (!lifetime.signal.aborted && label.name && running.get(key) === job && !labels.get(key)?.manual) {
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

  return { caption, captionModelOf, preview, recognize, running, labels }
}
