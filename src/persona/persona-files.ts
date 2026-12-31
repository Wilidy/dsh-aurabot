import {
  constants,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  copyFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { organized, storageRoot } from '../core/store/layout.ts'
import { dataDir, readJson } from '../core/store/index.ts'
import { deleteLook, saveLookImage } from './persona-look.ts'
import { ROOT } from '../core/support/util/root.ts'
import { bindingKey } from './bindings.ts'
import {
  normalizeActiveWindowSec,
  normalizeMinRecentMessages,
  normalizePersonaList,
  normalizeReferenceImages,
  parsePersonaFrontMatter,
  personaHeader,
  serializePersonaFrontMatter,
} from './frontmatter.ts'
import type { Target } from '../types/core/target.ts'

const BUNDLED = join(ROOT, 'data', 'personas')
const BUNDLED_IMAGE_RE = /\.(?:png|jpe?g|gif|webp)$/i
const whaleFolder = join(BUNDLED, 'dafeiyu')
const whaleVariants = ['dafeiyu-qq', 'dafeiyu-blue', 'dafeiyu-proplus']
const bundledFolder = (id: string) => whaleVariants.includes(id)
  ? join(whaleFolder, 'variants', id)
  : join(BUNDLED, id)

function bundledImages(id: string, folder: string) {
  if (id === 'dafeiyu' || whaleVariants.includes(id)) {
    return [
      id === 'dafeiyu' ? join(ROOT, 'data', 'assets', 'dafeiyu.jpg') : join(folder, 'cover.png'),
      join(whaleFolder, '3526.webp'),
      join(whaleFolder, 'deepseek.webp'),
    ]
  }
  return readdirSync(folder)
    .filter(file => BUNDLED_IMAGE_RE.test(file))
    .sort((left, right) => left.localeCompare(right))
    .map(file => join(folder, file))
}
const dir = () => dataDir('personas')
const MAX_PERSONA_SUPPLEMENT_CHARS = 12000

function supplementPath(id: string, target?: Target) {
  if (target) {
    if (target.type !== 'group' || !target.platform || !target.botId || !target.id)
      throw new Error('本群人格补全需要完整的群会话目标')
    const key = createHash('sha256').update(bindingKey(target)).digest('hex')
    return join(dir(), id, 'groups', key + '.md')
  }
  return join(dir(), id, 'supplement.md')
}

export function readPersonaSupplement(id: string, target?: Target): string {
  const sid = safeId(id)
  if (!sid) return ''
  const file = supplementPath(sid, target)
  if (!existsSync(file)) return ''
  try {
    return readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

export function savePersonaSupplement(id: string, supplement: string, target?: Target): string {
  const sid = safeId(id)
  if (!sid) throw new Error('人格 id 只能用英文字母、数字、- 和 _')
  const normalized = String(supplement ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (normalized.length > MAX_PERSONA_SUPPLEMENT_CHARS) {
    throw new Error(`人格补全内容不能超过 ${MAX_PERSONA_SUPPLEMENT_CHARS} 字`)
  }
  const file = supplementPath(sid, target)
  if (!normalized) {
    if (existsSync(file)) rmSync(file, { force: true })
    return ''
  }
  mkdirSync(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, normalized + '\n', 'utf8')
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
  return normalized
}

export function composePersonaBody(
  card: { id?: string; body?: string; supplement?: string; interests?: string[] } | null,
  target?: Target,
): string {
  const body = String(card?.body || '').trim()
  const supplement = String(card?.supplement || '').trim()
  const group = card?.id && target?.type === 'group' ? readPersonaSupplement(card.id, target) : ''
  const interests = card?.interests?.length
    ? '我平时感兴趣的话题：' + card.interests.join('、')
    : ''
  return [
    body,
    interests,
    supplement && '## 人格补全\n' + supplement,
    group && '## 本群人格补全\n' + group,
  ]
    .filter(Boolean)
    .join('\n\n')
}
export const personaDir = () => {
  seedPersonas()
  return dir()
}

const previousBundledDigests: Record<string, string[]> = {
  'dafeiyu.md': [
    '9f3ee5752ee3e73afe06ff735c0c931a595326da8d0e9481d2d22df9290b7200',
    '28034db45580d232a2416b0222af5f6cfb170add8d5b67c7909f7a339c7b4145',
    'e5c1c718d37aae1dd6d88422e46b1cb71a7f787cb6f97267f93e0eb185ad3bd0',
    'c67698d74b83cab43953f3d8128511eb294b1cc6c4337d0ec6a6cc046af22ed1',
    'a88bc300600f38056296dc7c23650c2914ab692afc96100b4ee02dda6b8416ea',
    'fbdb296335b432a381591d04ba1ada4a3566783f543a39fc863f8d4f3d9f675a',
    'c83aaac49ce943147eefee1c824b3e13bbd9ab38955848a426a6d657c389c302',
    '534fc5bc93d00b3343f19541baa3161d37090b26cd3adccd73e1e863a80c38b6',
    '61d72a12d92952a6fba2d96e506b5ed59346f156f98db76a94e587f51d6fbc5e',
  ],
  'xiaohui.md': [
    '572a2b047219520e393ebc3ba1f7ff065d22374bf481aa3f2f64db6e586c6d75',
    'e17a87a8133883eb17eb2e452d974328c342ad9e59f8b1e8f638f3355af4b740',
    '66a9131665116d74f8eb67196720c44dd9b1fa814f7c396654ddba899e75ed93',
    'c410517b4ed008c81c4737b096637c16756644aa5b5bb686319a57a753f0d309',
    'f097b41d20c0d676af3b026aae718628b5d7a59c8ecedb09af77df2b2b7c316a',
  ],
}

function seedBundledLook(id: string, folder: string, source: string) {
  if (existsSync(join(folder, 'look.json')) || existsSync(join(folder, 'look.img'))) return
  for (const image of bundledImages(id, source)) {
    try { saveLookImage(id, readFileSync(image), { append: true }) } catch {}
  }
}

export function seedPersonas(refreshDefault = false) {
  try {
    mkdirSync(dir(), { recursive: true })

    try {
      for (const entry of readdirSync(dir(), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue
        const rawId = entry.name.slice(0, -3)
        const id = safeId(rawId)
        if (!id || id !== rawId || existsSync(join(dir(), `.deleted-${id}`))) continue
        const destFolder = join(dir(), id)
        const destCard = join(destFolder, `${id}.md`)
        if (!existsSync(destCard)) {
          mkdirSync(destFolder, { recursive: true })
          copyFileSync(join(dir(), entry.name), destCard)
        }
      }
    } catch {}
    const roots = readdirSync(BUNDLED, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
    for (const id of new Set([...roots, ...whaleVariants])) {
      if (!id || id !== safeId(id) || existsSync(join(dir(), `.deleted-${id}`))) continue
      const srcFolder = bundledFolder(id)
      const cardName = `${id}.md`
      const srcCard = join(srcFolder, cardName)
      if (!existsSync(srcCard)) continue
      const destFolder = join(dir(), id)
      mkdirSync(destFolder, { recursive: true })
      const destCard = join(destFolder, cardName)
      const lookMeta = join(destFolder, 'look.json')
      const isNew = !existsSync(destCard)
      if (isNew) {
        copyFileSync(srcCard, destCard)
      } else if (refreshDefault && previousBundledDigests[cardName]) {
        const saved = readFileSync(destCard, 'utf8').replace(/\r\n/g, '\n')
        if (
          previousBundledDigests[cardName].includes(
            createHash('sha256').update(saved).digest('hex'),
          ) && !readJson(lookMeta, {})?.appearance
        ) {
          copyFileSync(srcCard, destCard)
        }
      }
      if (!isNew && whaleVariants.includes(id)) continue
      seedBundledLook(id, destFolder, srcFolder)
    }
  } catch (error) {}
}

export function parsePersona(id, raw) {
  return parsePersonaFrontMatter(id, raw)
}

export const safeId = (id) =>
  String(id || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40)

export const personaScope = new AsyncLocalStorage()

export function personaNow(cfg) {
  return safeId(personaScope.getStore() || cfg?.persona?.current || 'dafeiyu')
}

export const dataOwner = (cfg) => safeId(cfg?.persona?.dataOwner)

export function personaDataDir(cfg, id, ...parts) {
  const owner = dataOwner(cfg) || 'dafeiyu'
  const sid = safeId(id)
  return !sid || sid === owner ? dataDir(...parts) : dataDir('persona-data', sid, ...parts)
}

export function personaDataRoots(cfg) {
  const owner = dataOwner(cfg)
  const ids = new Set<string>()
  const roots = [dataDir('persona-data')]
  if (organized())
    roots.push(join(storageRoot(), 'mappings/personas'), join(storageRoot(), 'logs/personas'))
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && safeId(entry.name) === entry.name) ids.add(entry.name)
    }
  }
  return [
    { id: owner, dir: dataDir() },
    ...[...ids].map((id) => ({ id, dir: dataDir('persona-data', id) })),
  ]
}

export function listPersonas() {
  seedPersonas()
  const out = []
  let entries = []
  try {
    entries = readdirSync(dir(), { withFileTypes: true })
  } catch (error) {
    return out
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const id = entry.name
    if (safeId(id) !== id) continue
    const cardPath = join(dir(), id, `${id}.md`)
    if (!existsSync(cardPath)) continue
    try {
      const p = parsePersona(id, readFileSync(cardPath, 'utf8'))
      out.push({
        id,
        name: p.name,
        description: p.description,
        tags: p.tags,
        wakeWords: p.wakeWords,
        interests: p.interests,
        referenceImages: p.referenceImages,
        minRecentMessages: p.minRecentMessages,
        activeWindowSec: p.activeWindowSec,
        chars: p.body.length,
      })
    } catch (error) {}
  }
  return out.sort((a, b) => whaleVariants.indexOf(a.id) - whaleVariants.indexOf(b.id))
}

export function readPersona(id) {
  seedPersonas()
  const sid = safeId(id)
  if (!sid) return null
  const f = join(dir(), sid, `${sid}.md`)
  if (!existsSync(f)) return null
  const raw = readFileSync(f, 'utf8')
  return { ...parsePersona(sid, raw), raw, supplement: readPersonaSupplement(sid) }
}

export function savePersona(
  id,
  {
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
    supplement,
    sourceHeader,
  }: {
    sourceHeader?: string
    name?: string
    description?: string
    tags?: string[] | string
    wakeWords?: string[] | string
    interests?: string[] | string
    referenceImages?: string[] | string
    appearance?: string
    minRecentMessages?: number | string
    activeWindowSec?: number | string
    body?: string
    supplement?: string
  } = {},
) {
  const sid = safeId(id)
  if (!sid) throw new Error('人格 id 只能用英文字母、数字、- 和 _')
  if (!String(body || '').trim()) throw new Error('人格内容不能是空的')
  const folder = join(dir(), sid)
  mkdirSync(folder, { recursive: true })
  const existing = readPersona(sid)
  const intro = String(description ?? existing?.description ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
  const nextWakeWords =
    wakeWords === undefined ? (existing?.wakeWords ?? []) : normalizePersonaList(wakeWords)
  const nextInterests =
    interests === undefined ? (existing?.interests ?? []) : normalizePersonaList(interests)
  const nextReferenceImages =
    referenceImages === undefined
      ? (existing?.referenceImages ?? [])
      : normalizeReferenceImages(referenceImages)
  const nextMinRecentMessages =
    minRecentMessages === undefined
      ? existing?.minRecentMessages
      : normalizeMinRecentMessages(minRecentMessages)
  const nextActiveWindowSec =
    activeWindowSec === undefined
      ? existing?.activeWindowSec
      : normalizeActiveWindowSec(activeWindowSec)
  const legacyLook = existing && existing.appearance === undefined && appearance === undefined
    ? readJson(join(folder, 'look.json'), {})?.appearance
    : undefined
  const content = serializePersonaFrontMatter({
    appearance: appearance ?? existing?.appearance ?? (typeof legacyLook === 'string' ? legacyLook : undefined),
    sourceHeader: existing
      ? personaHeader(existing.raw)?.[0]
      : typeof sourceHeader === 'string'
        ? sourceHeader
        : undefined,
    id: sid,
    name: name || sid,
    description: intro,
    tags: tags ?? [],
    wakeWords: nextWakeWords,
    interests: nextInterests,
    referenceImages: nextReferenceImages,
    minRecentMessages: nextMinRecentMessages,
    activeWindowSec: nextActiveWindowSec,
    body: String(body),
  })
  writeFileSync(join(folder, `${sid}.md`), content, 'utf8')
  if (supplement !== undefined) savePersonaSupplement(sid, supplement)
  return readPersona(sid)
}

// Resolve the fallback before deleting the selected card. Never replace another
// user's edits to the bundled card just because it becomes the default again.
export function restoreBundledPersona(id: string, reset = false) {
  if (!id || id !== safeId(id)) throw Error('默认人格 ID 无效')
  const root = dir()
  const folder = join(root, id)
  const name = id + '.md'
  const file = join(folder, name)
  const source = bundledFolder(id)
  if (!existsSync(join(source, name))) throw Error('缺少框架默认人格文件，请修复安装后重试')
  if (existsSync(folder) && !lstatSync(folder).isDirectory()) throw Error('默认人格目录无效')
  if (!reset && existsSync(file)) return
  const previous = reset && existsSync(folder) ? join(root, '.reset-' + randomUUID()) : ''
  if (previous) renameSync(folder, previous)
  try {
    mkdirSync(folder, { recursive: true })
    copyFileSync(join(source, name), file, constants.COPYFILE_EXCL)
    seedBundledLook(id, folder, source)
    rmSync(join(root, '.deleted-' + id), { force: true })
  } catch (error) {
    if (previous) {
      rmSync(folder, { recursive: true, force: true })
      renameSync(previous, folder)
    }
    throw error
  }
  if (previous) rmSync(previous, { recursive: true, force: true })
}

export function deletePersona(id) {
  const sid = safeId(id)
  if (!sid || sid !== id) throw new Error('人格 id 无效')
  const folder = join(dir(), sid)
  if (existsSync(join(bundledFolder(sid), sid + '.md')) || existsSync(join(dir(), sid + '.md')))
    writeFileSync(join(dir(), '.deleted-' + sid), '', { flag: 'a' })
  deleteLook(sid)
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true })
}
