import { personaNow, readPersona } from '../../../src/persona/personas.ts'
import { readLook } from '../../../src/persona/persona-look.ts'
import {
  defaultStickerFormat, independentTraits, stickerTerms, stickerTraitKeys,
} from '../../../src/core/config/sticker-naming.ts'
import type { StickerLabel, StickerSubject } from '../../../src/core/message/media/sticker-label.ts'

const clip = (s: string, limit: number) => [...s].slice(0, limit).join('')
const fields = ['name', 'description', 'subject', 'category', 'tags']

export function stickerRule(cfg) {
  const id = personaNow(cfg)
  const rule = cfg?.stickers?.naming?.[id]
  if (rule?.enabled !== true) return
  const name = rule.name || readPersona(id)?.name
  const traits = stickerTraitKeys(rule.traits)
  if (!name || !independentTraits(traits)) return
  const reference = rule.reference ? readLook(id).images.find(img => img.reference) : undefined
  return {
    id, name: clip(name, 12), traits, aliases: stickerTerms(rule.aliases),
    format: rule.format || defaultStickerFormat,
    referenceId: reference?.id, referenceHash: reference?.hash,
    requireReference: rule.reference === true,
  }
}
export type StickerRule = ReturnType<typeof stickerRule>

function matchingTraits(person: StickerSubject, rule: StickerRule) {
  const observed = new Set(stickerTraitKeys(person.traits))
  return independentTraits(rule.traits.filter(t => observed.has(t)))
}

// 旧版仅有 edited，无法分辨哪些字段来自用户，保守地整张保护。
export function protectedFields(item): string[] {
  if (Array.isArray(item.manualFields)) return item.manualFields
  if (item.edited) return fields
  return [
    ...(item.name && item.name !== item.description ? ['name'] : []),
    ...(item.tags?.length && !item.description ? ['tags'] : []),
  ]
}

export function proposeName(item, label: StickerLabel, rule: StickerRule) {
  if (!rule || !Array.isArray(label.subjects) || !label.subjects.length) return
  const locked = protectedFields(item)
  if (locked.includes('subject') || locked.includes('name')) return
  const matches = label.subjects.filter(p =>
    typeof p?.confidence === 'number' && p.confidence >= 0.9 && p.confidence <= 1 &&
    (!rule.requireReference || (rule.referenceHash && p.reference === rule.referenceHash)) &&
    matchingTraits(p, rule))
  if (matches.length !== 1) return
  const person = matches[0]
  const action = person.action || label.category || ''
  const title = rule.format.replace(/\{(角色|动作|情绪)\}/g,
    (_, token) => token === '角色' ? rule.name : token === '动作' ? action : label.category || '')
    .replace(/^[\s·/_-]+|[\s·/_-]+$/g, '').trim()
  const others = label.subjects.filter(p => p !== person).map(p => p?.subject)
  if (others.some(s => !s || typeof s !== 'string')) return
  const subject = [rule.name, ...others].join('、')
  // 多人同框时始终保留其他主体，放不下就继续使用通用标注。
  if ([...subject].length > 24) return
  const name = clip(title || rule.name, 12)
  const tags = [...new Set([...(item.tags || []), ...(label.tags || []), action, label.category]
    .filter(Boolean).map(t => clip(t, 8)))].slice(0, 5)
  return { name, subject, ...(!locked.includes('tags') && { tags }) }
}

// 通用标注留在素材上。人格专属名称仅对当前人格可见，不写回平台、识图缓存或其他人格。
export function displaySticker(item, rule: StickerRule) {
  const { personaNames, subjects, manualFields, ...base } = item
  const overlay = rule && personaNames?.[rule.id]
  if (!overlay) return base
  const locked = protectedFields(item)
  if (locked.includes('subject')) return base
  return {
    ...base, ...overlay,
    ...(locked.includes('name') && { name: base.name }),
    ...(locked.includes('tags') && { tags: base.tags }),
    personaNamed: true, roleAliases: rule.aliases,
  }
}

export function applyCaption(item, label: StickerLabel, redo: boolean, rule: StickerRule) {
  const locked = protectedFields(item)
  const values = {
    name: clip((redo && label.title) || label.name, 12),
    description: label.name, category: label.category, subject: label.subject, tags: label.tags,
  }
  for (const [key, value] of Object.entries(values)) {
    if (locked.includes(key) || !value || (Array.isArray(value) && !value.length)) continue
    if (!redo && (key === 'name' || key === 'tags') && item[key]?.length) continue
    item[key] = value
  }
  item.manualFields = locked
  if (label.subjects) item.subjects = label.subjects
  if (rule) {
    const next = proposeName(item, label, rule)
    if (next) item.personaNames = { ...item.personaNames, [rule.id]: next }
    else if (item.personaNames) delete item.personaNames[rule.id]
  }
}
