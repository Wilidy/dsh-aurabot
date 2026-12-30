// 只存用户填写的规则。人格名称和参考图均从当前人格读取。
export type StickerNamingRule = {
  enabled: boolean
  name: string
  aliases: string
  traits: string
  format: string
  reference: boolean
}

export const defaultStickerFormat = '{角色}·{动作}'

const clean = (s: unknown, max: number) => typeof s === 'string'
  ? Array.from(s.replace(/[<>\x00-\x1f]/g, ' ').trim()).slice(0, max).join('') : ''

export function stickerTerms(value: unknown) {
  if (typeof value !== 'string') return []
  const parts = value.split(/[,，、;；\n]/).map(v => clean(v, 24)).filter(Boolean)
  return [...new Set(parts)].slice(0, 16)
}

export function stickerTraitKeys(value: unknown) {
  const terms = Array.isArray(value) ? value : stickerTerms(value)
  const keys = terms.map(s => clean(s, 24).toLowerCase().replace(/\s/g, '').replace(/色?头发|色发/g, '发'))
  return [...new Set(keys)].filter(t => [...t].length > 1)
}

// 「蓝发、蓝色头发、长蓝发」只能作为一条依据。编辑时和命名时采用相同标准。
export function independentTraits(keys: string[]) {
  return keys.some((key, i) => keys.slice(i + 1).some(other => !key.includes(other) && !other.includes(key)))
}

export function normalizeStickerNaming(raw: unknown) {
  const rules: Record<string, StickerNamingRule> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return rules
  for (const [id, value] of Object.entries(raw)) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id) || id in Object.prototype ||
        !value || typeof value !== 'object' || Array.isArray(value)) continue
    const format = clean(value.format, 48)
    rules[id] = {
      enabled: value.enabled === true,
      name: clean(value.name, 12),
      aliases: stickerTerms(value.aliases).join('、'),
      traits: stickerTerms(value.traits).join('、'),
      format: format.includes('{角色}') ? format : defaultStickerFormat,
      reference: value.reference === true,
    }
  }
  return rules
}
