export interface PersonaFrontMatter {
  id: string
  name: string
  description: string
  tags: string[]
  wakeWords: string[]
  interests: string[]
  referenceImages: string[]
  appearance?: string
  minRecentMessages?: number
  activeWindowSec?: number
  body: string
}

export interface SerializePersonaInput {
  sourceHeader?: string
  id?: string
  name?: string
  description?: string
  tags?: readonly string[] | string
  wakeWords?: readonly string[] | string
  interests?: readonly string[] | string
  referenceImages?: readonly string[] | string
  appearance?: string
  minRecentMessages?: number | string
  activeWindowSec?: number | string
  body: string
}

export type ImportPersonaResult =
  | {
      ok: true
      id: string
      name: string
      description: string
      tags: string[]
      wakeWords: string[]
      interests: string[]
      referenceImages: string[]
      appearance?: string
      minRecentMessages?: number
      activeWindowSec?: number
      body: string
      hasFrontMatter: boolean
      sourceHeader?: string
    }
  | {
      ok: false
      error: string
    }

const RESERVED_PERSONA_IDS = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const VALID_PERSONA_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/

export function isValidPersonaId(id: string): boolean {
  const trimmed = String(id || '').trim()
  return VALID_PERSONA_ID_RE.test(trimmed) && !RESERVED_PERSONA_IDS.test(trimmed)
}

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

export function normalizePersonaList(raw: unknown): string[] {
  let items: string[] = []
  if (Array.isArray(raw)) {
    items = raw.map((item) => stripQuotes(String(item ?? '')))
  } else if (typeof raw === 'string') {
    const unwrapped = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
    items = unwrapped.split(/[,，\r\n]+/).map((item) => stripQuotes(item))
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

export const MAX_REFERENCE_IMAGES = 8

export function githubRawImageUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim()
  try {
    const url = new URL(trimmed)
    if (url.hostname === 'github.com') {
      const blobMatch = url.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/)
      if (blobMatch) {
        return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}/${blobMatch[4]}`
      }
    }
    return url.href
  } catch {
    return trimmed
  }
}

export function normalizeReferenceImages(raw: unknown): string[] {
  let items: string[] = []
  if (Array.isArray(raw)) {
    items = raw.map((item) => stripQuotes(String(item ?? '')))
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          items = parsed.map((item) => stripQuotes(String(item ?? '')))
        }
      } catch {
        const unwrapped = trimmed.slice(1, -1)
        items = unwrapped.split(/[,，\r\n]+/).map((item) => stripQuotes(item))
      }
    } else {
      items = trimmed.split(/[,，\r\n]+/).map((item) => stripQuotes(item))
    }
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!item || seen.has(item)) continue
    try {
      const url = new URL(item)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
      const href = url.href
      if (seen.has(href)) continue
      seen.add(href)
      out.push(href)
      if (out.length >= MAX_REFERENCE_IMAGES) break
    } catch {
      continue
    }
  }
  return out
}

export function normalizeMinRecentMessages(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const text = typeof raw === 'string' ? stripQuotes(raw) : String(raw)
  if (!text) return undefined
  const num = Number(text)
  if (!Number.isFinite(num)) return undefined
  return Math.max(0, Math.min(9999, Math.round(num)))
}

export function normalizeActiveWindowSec(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const text = typeof raw === 'string' ? stripQuotes(raw) : String(raw)
  if (!text) return undefined
  const num = Number(text)
  if (!Number.isFinite(num)) return undefined
  return Math.max(30, Math.min(86400, Math.round(num)))
}

const headerPattern = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/
const listFields = new Set(['tags', 'wakeWords', 'interests', 'referenceImages'])
const managedFields = new Set([
  'name',
  'description',
  'appearance',
  'minRecentMessages',
  'activeWindowSec',
  ...listFields,
])

export function personaHeader(raw: string) {
  return headerPattern.exec(raw.replace(/^\uFEFF/, ''))
}

function preservedLines(sourceHeader: string): string[] {
  const header = personaHeader(sourceHeader)
  if (!header) return []
  let inList = false
  return header[1].split(/\r?\n/).filter((line) => {
    if (inList && /^\s*-\s*(.+)$/.test(line)) return false
    const field = /^(\w+):\s*(.*)$/.exec(line)
    inList = !!field && listFields.has(field[1]) && !field[2].trim()
    return !field || !managedFields.has(field[1])
  })
}

export function parsePersonaFrontMatter(id: string, raw: string): PersonaFrontMatter {
  let text = String(raw || '').replace(/^\uFEFF/, '')
  const meta: Omit<PersonaFrontMatter, 'body'> = {
    id,
    name: id,
    description: '',
    tags: [],
    wakeWords: [],
    interests: [],
    referenceImages: [],
  }
  const match = personaHeader(text)
  if (match) {
    let listField: 'tags' | 'wakeWords' | 'interests' | 'referenceImages' | null = null
    const collected: Record<'tags' | 'wakeWords' | 'interests' | 'referenceImages', string[]> = {
      tags: [],
      wakeWords: [],
      interests: [],
      referenceImages: [],
    }
    for (const line of match[1].split(/\r?\n/)) {
      const listItem = listField ? line.match(/^\s*-\s*(.+)$/) : null
      if (listField && listItem) {
        collected[listField].push(listItem[1])
        continue
      }
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) {
        listField = null
        continue
      }
      const [, key, rawValue] = kv
      listField = null
      if (key === 'name') {
        meta.name = stripQuotes(rawValue) || id
      } else if (key === 'description') {
        meta.description = stripQuotes(rawValue)
      } else if (key === 'appearance') {
        let value = stripQuotes(rawValue)
        if (rawValue.startsWith('"')) {
          try { value = JSON.parse(rawValue) } catch {  }
        }
        meta.appearance = value.trim().slice(0, 2000)
      } else if (
        key === 'tags' ||
        key === 'wakeWords' ||
        key === 'interests' ||
        key === 'referenceImages'
      ) {
        const trimmed = rawValue.trim()
        if (!trimmed) {
          listField = key
          collected[key] = []
        } else {
          collected[key] =
            key === 'referenceImages'
              ? normalizeReferenceImages(trimmed)
              : normalizePersonaList(trimmed)
        }
      } else if (key === 'minRecentMessages') {
        const parsed = normalizeMinRecentMessages(rawValue)
        if (parsed !== undefined) meta.minRecentMessages = parsed
      } else if (key === 'activeWindowSec') {
        const parsed = normalizeActiveWindowSec(rawValue)
        if (parsed !== undefined) meta.activeWindowSec = parsed
      }
    }
    meta.tags = normalizePersonaList(collected.tags)
    meta.wakeWords = normalizePersonaList(collected.wakeWords)
    meta.interests = normalizePersonaList(collected.interests)
    meta.referenceImages = normalizeReferenceImages(collected.referenceImages)
    text = text.slice(match[0].length)
  }
  return { ...meta, body: text.trim() }
}

export function serializePersonaFrontMatter({
  sourceHeader = '',
  id = '',
  name,
  description,
  tags,
  wakeWords,
  interests,
  referenceImages,
  appearance,
  minRecentMessages,
  activeWindowSec,
  body,
}: SerializePersonaInput): string {
  const safeName =
    String(name || id)
      .replace(/[\r\n]+/g, ' ')
      .trim() || id
  const safeDesc = String(description || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
  const cleanTags = normalizePersonaList(tags)
  const cleanWakeWords = normalizePersonaList(wakeWords)
  const cleanInterests = normalizePersonaList(interests)
  const cleanReferenceImages = normalizeReferenceImages(referenceImages)
  const cleanMinRecentMessages = normalizeMinRecentMessages(minRecentMessages)
  const cleanActiveWindowSec = normalizeActiveWindowSec(activeWindowSec)
  const lines = [`name: ${safeName}`]
  if (safeDesc) lines.push(`description: ${safeDesc}`)
  lines.push(`tags: [${cleanTags.join(', ')}]`)
  if (cleanWakeWords.length) lines.push(`wakeWords: [${cleanWakeWords.join(', ')}]`)
  if (cleanInterests.length) lines.push(`interests: [${cleanInterests.join(', ')}]`)
  if (cleanMinRecentMessages !== undefined)
    lines.push(`minRecentMessages: ${cleanMinRecentMessages}`)
  if (cleanActiveWindowSec !== undefined) lines.push(`activeWindowSec: ${cleanActiveWindowSec}`)
  const look = appearance ?? (sourceHeader ? parsePersonaFrontMatter(id, sourceHeader).appearance : undefined)
  if (look !== undefined) lines.push('appearance: ' + JSON.stringify(look.trim().slice(0, 2000)))
  if (cleanReferenceImages.length) {
    lines.push(
      `referenceImages: [${cleanReferenceImages.map((url) => JSON.stringify(url)).join(', ')}]`,
    )
  }
  const eol = sourceHeader.includes('\r\n') ? '\r\n' : '\n'
  lines.push(...preservedLines(sourceHeader))
  return ['---', ...lines, '---', '', String(body || '').trim(), ''].join(eol)
}

function deriveImportId(baseName: string): string {
  const slug = String(baseName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (slug && isValidPersonaId(slug)) return slug
  return 'persona-' + Date.now().toString(36)
}

function validateFrontMatterBlock(block: string): string | null {
  let inList = false
  let custom = false
  const lines = block.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (custom && /^\s/.test(line)) continue
    if (/^\s*-\s+/.test(line)) {
      if (!inList) {
        return `导入失败：front matter 格式错误（第 ${index + 1} 行列表项缺少所属字段）`
      }
      continue
    }
    const kv = line.match(/^([^\s:#][^:\r\n]*):\s*(.*)$/)
    if (!kv) {
      return `导入失败：front matter 格式错误（第 ${index + 1} 行无法解析）`
    }
    const rawValue = kv[2].trim()
    custom = !managedFields.has(kv[1])
    inList = rawValue === ''
    if (custom) continue
    if (
      (rawValue.startsWith('[') && !rawValue.endsWith(']')) ||
      (!rawValue.startsWith('[') && rawValue.endsWith(']'))
    ) {
      return `导入失败：front matter 格式错误（第 ${index + 1} 行方括号未闭合）`
    }
  }
  return null
}

export function parseImportedPersonaMarkdown(
  fileName: string,
  rawText: string,
): ImportPersonaResult {
  const text = String(rawText ?? '').replace(/^\uFEFF/, '')
  if (!text.trim()) {
    return { ok: false, error: '导入失败：Markdown 文件为空' }
  }
  const cleanBaseName = String(fileName || '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(?:md|markdown)$/i, '')
    .trim()

  const startsWithFence = /^---[ \t]*(?:\r?\n|$)/.test(text)
  const match = personaHeader(text)
  const hasFrontMatter = !!match
  if (startsWithFence) {
    if (!match) {
      return { ok: false, error: '导入失败：front matter 格式错误（缺少结束分隔线 ---）' }
    }
    const validationError = validateFrontMatterBlock(match[1])
    if (validationError) return { ok: false, error: validationError }
  }

  const parsed = parsePersonaFrontMatter('', text)
  if (!parsed.body.trim()) {
    return { ok: false, error: '导入失败：人格正文为空' }
  }

  const id = deriveImportId(cleanBaseName)
  const name = hasFrontMatter
    ? parsed.name.trim() || cleanBaseName || '导入人格'
    : cleanBaseName || '导入人格'

  return {
    ok: true,
    id,
    name,
    description: hasFrontMatter ? parsed.description : '',
    tags: hasFrontMatter ? parsed.tags : [],
    wakeWords: hasFrontMatter ? parsed.wakeWords : [],
    interests: hasFrontMatter ? parsed.interests : [],
    ...(parsed.appearance !== undefined ? { appearance: parsed.appearance } : {}),
    referenceImages: hasFrontMatter ? parsed.referenceImages : [],
    ...(hasFrontMatter && parsed.minRecentMessages !== undefined
      ? { minRecentMessages: parsed.minRecentMessages }
      : {}),
    ...(hasFrontMatter && parsed.activeWindowSec !== undefined
      ? { activeWindowSec: parsed.activeWindowSec }
      : {}),
    body: parsed.body,
    hasFrontMatter,
    ...(match && preservedLines(match[0]).length ? { sourceHeader: match[0] } : {}),
  }
}
