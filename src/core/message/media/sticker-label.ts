import { readJson, writeJson } from '../../store/index.ts'

export function stickerLabel(raw: unknown) {
  if (typeof raw !== 'string') return ''
  const text = raw
    .replace(/[<>\x00-\x1f]/g, ' ')
    .trim()
    .slice(0, 80)
  const core = text.replace(/[\s\[\]【】。.!！]/g, '')
  if (
    !core ||
    /^(?:(?:平台|商城|动画|自定义|未知|普通)?(?:图片|表情包?|动图|贴纸)|未知|未识别|无法识别(?:的)?(?:图片|画面|表情包?)?|识别失败|无描述|未命名|image|sticker|unknown|null|undefined)$/i.test(
      core,
    )
  )
    return ''
  return text
}

export interface StickerLabel {
  title?: string
  name: string
  tags: string[]
  category?: string
  subject?: string
  noVision?: boolean
}

export function createStickerLabels(file?: string) {
  const entries = new Map<string, StickerLabel>()
  const saved = file && readJson(file, [])
  if (Array.isArray(saved)) {
    for (const row of saved.slice(-1024)) {
      const name = stickerLabel(row?.description)
      if (!name || !/^[0-9a-f]{64}$/.test(row?.hash)) continue
      entries.set(row.hash, {
        name,
        category: row.category,
        subject: row.subject,
        tags: Array.isArray(row.tags) ? row.tags : [],
      })
    }
  }
  return {
    get: (hash: string) => entries.get(hash),
    set(hash: string, label: StickerLabel) {
      if (!hash || !stickerLabel(label.name)) return
      entries.delete(hash)
      entries.set(hash, label)
      if (entries.size > 1024) entries.delete(entries.keys().next().value)
      if (file)
        writeJson(
          file,
          Array.from(entries, ([hash, { name, category, subject, tags }]) => ({
            hash,
            description: name,
            category,
            subject,
            tags,
          })),
        )
    },
  }
}
