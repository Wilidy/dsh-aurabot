import { randomUUID, createHash } from 'node:crypto'
import type { StickerLabel } from '../../../src/core/message/media/sticker-label.ts'
import { existsSync, readFileSync } from 'node:fs'
import { displaySticker, proposeName, protectedFields, stickerRule } from './naming.ts'

// 预览令牌仅在当前账号的图库实例中有效。客户端只能确认服务器已给出的改动。
export function createNamePreview({ getConfig, loadLibrary, saveLibrary, stickerPath, recognize, labels, lifetime }) {
  const pending = new Map<string, {
    at: number; md5: string; version: string; rule: string; overlay: ReturnType<typeof proposeName>
    label?: StickerLabel
  }>()
  const instance = randomUUID()
  const fingerprint = data => createHash('sha256').update(instance).update(JSON.stringify(data)).digest('hex')
  // 旧图可能没有 revision。补录名称、后台标注也会改变预览，单纯发送和计数则不影响它。
  const version = it => fingerprint([it.edited, it.revision, it.at, it.file, it.manualFields,
    it.name, it.description, it.subject, it.tags, it.category, it.subjects])
  const ttl = 15 * 60_000
  const expire = () => {
    for (const [token, row] of pending) {
      if (Date.now() - row.at < ttl && pending.size <= 2000) break
      pending.delete(token)
    }
  }

  async function previewNames(ids: unknown, inspect = false, expectedRule?: string) {
    const rule = stickerRule(getConfig())
    if (!rule || (rule.requireReference && !rule.referenceHash))
      return { ok: false, message: '请为当前人格启用命名，填写至少两个不同特征，并检查关联的人设图。' }
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000 ||
        ids.some(id => typeof id !== 'string') || (inspect && ids.length !== 1))
      return { ok: false, message: '请先选择需要预览的表情' }
    const key = fingerprint(rule)
    // 预览后切换账号、同名人格或参考图时，必须先重新确认，再把图片交给视觉模型。
    if (lifetime.signal.aborted || (inspect && key !== expectedRule))
      return { ok: false, message: '人格、命名规则或账号已变化，请重新预览' }
    const selected = new Set(ids)
    const rows = []
    for (const item of loadLibrary().items) {
      if (!selected.has(item.md5) || !existsSync(stickerPath(item))) continue
      const before = displaySticker(item, rule)
      const row = { md5: item.md5, before: before.name || before.description || '未命名' }
      if (protectedFields(item).some(f => f === 'name' || f === 'subject')) {
        rows.push({ ...row, reason: '保留人工标注' })
        continue
      }
      let label = item
      if (inspect) {
        // 只有用户主动选择补识别才发送图片。重用已并发进行的视觉请求。
        const bytes = readFileSync(stickerPath(item))
        const cached = labels.get(createHash('sha256').update(bytes).digest('hex'))
        const reusable = cached?.subjects?.length && (!rule.requireReference ||
          cached.subjects.some(p => p.reference === rule.referenceHash))
        label = reusable ? cached : await recognize(bytes, item.summary || '', true, rule)
        if (lifetime.signal.aborted || fingerprint(stickerRule(getConfig()) ?? null) !== key)
          return { ok: false, message: '人格或账号已变化，请重新预览' }
        if (label.noVision) return { ok: false, message: '当前模型不支持看图，请先选择支持图片的视觉模型。' }
        if (!label.name) return { ok: false, message: '这张表情未能识别，已暂停。请检查视觉模型后重试。' }
        const latest = loadLibrary().items.find(i => i.md5 === item.md5)
        if (!latest || version(latest) !== version(item)) {
          rows.push({ ...row, reason: '素材已变更' })
          continue
        }
      }
      const overlay = proposeName(item, label, rule)
      if (!overlay) {
        const missing = !Array.isArray(label.subjects) || !label.subjects.length || (rule.requireReference &&
          !label.subjects.some(s => s?.reference === rule.referenceHash))
        rows.push({ ...row, reason: missing && !inspect ? '缺少识别依据' : '特征不够明确', missing: missing && !inspect })
        continue
      }
      if (before.name === overlay.name && before.subject === overlay.subject &&
          (!overlay.tags || JSON.stringify(before.tags) === JSON.stringify(overlay.tags))) {
        rows.push({ ...row, reason: '已符合规则' })
        continue
      }
      const token = randomUUID()
      pending.set(token, {
        at: Date.now(), md5: item.md5, version: version(item), rule: key,
        overlay, label: inspect ? label : undefined,
      })
      rows.push({ ...row, token, after: overlay.name, subject: overlay.subject, tags: overlay.tags })
    }
    expire()
    return { ok: true, rows, persona: rule.name, ruleVersion: key }
  }

  function applyNames(tokens: unknown) {
    const rule = stickerRule(getConfig())
    if (!rule || lifetime.signal.aborted || !Array.isArray(tokens) || !tokens.length ||
        tokens.length > 2000 || tokens.some(t => typeof t !== 'string'))
      return { ok: false, message: '请重新预览需要命名的表情' }
    expire()
    const key = fingerprint(rule)
    const lib = loadLibrary()
    const byId = new Map<string, any>(lib.items.map(item => [item.md5, item]))
    const changed = []
    const selected = new Set(tokens)
    for (const token of selected) {
      const row = pending.get(token)
      const item = row && byId.get(row.md5)
      if (!row || row.rule !== key || !item || row.version !== version(item) || !existsSync(stickerPath(item))) continue
      item.manualFields = protectedFields(item)
      if (row.label) {
        const { name, category, subject, tags, subjects } = row.label
        // 补识别只在确认后填空，不替换原有画面和用户手动清空的字段。
        const missing = key => !item.manualFields.includes(key) && !item[key]?.length
        if (missing('name')) item.name = name
        if (missing('description')) item.description = name
        if (missing('subject')) item.subject = subject
        if (missing('category')) item.category = category
        if (missing('tags')) item.tags = tags
        item.subjects = subjects
      }
      item.personaNames = { ...item.personaNames, [rule.id]: row.overlay }
      item.edited = randomUUID()
      changed.push(displaySticker(item, rule))
    }
    if (changed.length) saveLibrary(lib)
    for (const token of selected) pending.delete(token)
    const skipped = selected.size - changed.length
    return { ok: true, changed, skipped, message: '已命名 ' + changed.length + ' 张' +
      (skipped ? '，跳过 ' + skipped + ' 张已变化或预览过期的表情' : '') }
  }
  return { previewNames, applyNames }
}
