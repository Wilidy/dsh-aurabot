import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isValidPersonaId, parsePersonaFrontMatter } from '../../../persona/frontmatter.ts'
import { storageRoot } from '../version-root.ts'
import { readLegacyMemory } from './persona-memory.ts'
import { serviceSettings, customScripts } from './v1-services.ts'
import { regular, entries } from './v1-files.ts'
import { historyOf, readRules } from './v1-history.ts'
import { futureReminders } from './v1-reminders.ts'
import { cardLook, creations, installLook, supplements } from './v1-assets.ts'
import { collectImpressions } from './v1-impressions.ts'
import { legacyStickers } from './v1-stickers.ts'

const valid = (id: string) => typeof id === 'string' && id === id.trim() && isValidPersonaId(id)
const read = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')

async function readSource(dir: string) {
  const db = join(dir, 'memory.sqlite')
  const wal = db + '-wal'
  if (!regular(db) || regular(join(dir, 'memory-json-fallback.json'))) {
    if (!regular(join(dir, 'memories.json'))) {
      if (regular(db)) throw Error('未找到 V1 回退记忆文件')
      return
    }
    return readLegacyMemory(dir, true)
  }
  const stamp = () =>
    [db, wal]
      .map((path) => {
        if (!regular(path)) return ''
        const s = lstatSync(path)
        return [s.size, s.mtimeMs, s.ino].join('/')
      })
      .join('|')
  const temp = await mkdtemp(join(tmpdir(), 'aurabot-read-v1-'))
  try {
    const before = stamp()
    const copy = join(temp, 'memory.sqlite')
    await copyFile(db, copy)
    if (regular(wal)) await copyFile(wal, copy + '-wal')
    if (before !== stamp()) throw Error('请关闭 V1 后重试')
    return await readLegacyMemory(temp, true)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

const defaultDigest = '70295531945326e1aa77fe26d01970124e3d011080cdadaa5e68f5f5f9c70f14'
type Card = { id: string; raw: string; name: string; look?: ReturnType<typeof cardLook> }

export async function scanV1() {
  const root = dirname(storageRoot())
  const config = join(root, 'config.json')
  const cfg = regular(config) ? JSON.parse(read(config)) : {}
  const current = valid(cfg.persona?.current) ? cfg.persona.current : 'dafeiyu'
  const owner = valid(cfg.persona?.dataOwner) ? cfg.persona.dataOwner : current
  const cards: Card[] = []
  const names = new Map<string, string>()
  const dir = join(root, 'personas')
  for (const file of entries(dir)) {
    if (!file.isFile() || !file.name.endsWith('.md')) continue
    const id = file.name.slice(0, -3)
    if (!valid(id)) continue
    const raw = read(join(dir, file.name))
    const { name, body } = parsePersonaFrontMatter(id, raw)
    if (!body) continue
    names.set(id, name)
    const look = cardLook(dir, id)
    if (
      !look &&
      id === 'dafeiyu' &&
      createHash('sha256').update(raw).digest('hex') === defaultDigest
    )
      continue
    cards.push({ id, raw, name, look })
  }
  const others = join(root, 'persona-data')
  const roots = [{ id: owner, dir: root }]
  for (const d of entries(others)) {
    if (d.isDirectory() && valid(d.name) && d.name !== owner)
      roots.push({ id: d.name, dir: join(others, d.name) })
  }

  const blocked = new Set<string>()
  const sources = []
  const ownerQQ = String(cfg.ownerQQ || '')
  const additions: Record<string, string> = Object.create(null)
  for (const card of cards)
    if (!roots.some((r) => r.id === card.id))
      roots.push({ id: card.id, dir: join(others, card.id) })
  if (!roots.some((r) => r.id === current)) roots.push({ id: current, dir: join(others, current) })
  for (const { id, dir } of roots) {
    if (dir !== root) regular(dir, true)
    const history = historyOf(dir)
    const state = (await readSource(dir)) ?? { items: [] }
    for (const [qq, p] of Object.entries<any>(state.profiles || {}))
      if (p?.noMemory) blocked.add(qq)
    const extra = supplements(root, dir, cfg, id === current, state)
    if (extra && (cards.some((c) => c.id === id) || id === 'dafeiyu')) additions[id] = extra
    const reminders = futureReminders(dir, root, ownerQQ)
    sources.push({ id, state, history, reminders })
  }
  const memories = sources
    .map(({ id, state, history, reminders }) => {
      const data = collectImpressions(state, blocked)
      return {
        id,
        name: names.get(id) || id,
        data,
        history,
        reminders,
        entries: data.items.length,
        days: history.days.length,
        people: Object.keys(data.people).length,
        groups: Object.keys(data.groups).length,
      }
    })
    .filter((m) => m.people || m.groups || m.entries || m.days || m.reminders.length)
  let stickers: ReturnType<typeof legacyStickers> = []
  let stickerIndexError = false
  try {
    stickers = legacyStickers(root)
  } catch {
    stickerIndexError = true
  }
  return {
    current,
    ownerQQ,
    additions,
    works: creations(root),
    stickers,
    stickerIndexError,
    cards,
    memories,
    blocked: [...blocked],
    rules: readRules(root),
    services: serviceSettings(cfg),
    scripts: customScripts(root, cfg),
  }
}

export function importCards(cards: Card[], dir: string) {
  if (!regular(dir, true)) throw Error('V2 人格卡目录不可用')
  const ids = new Map<string, string>()
  let added = 0
  for (const { id, raw, look } of cards) {
    for (let n = 0; ; n++) {
      const suffix = n === 0 ? '' : n === 1 ? '-v1' : '-v1-' + n
      const target = id.slice(0, 40 - suffix.length) + suffix
      const folder = join(dir, target)
      const path = join(folder, target + '.md')
      if (regular(folder, true) && regular(path)) {
        if (read(path) !== raw) continue
      } else {
        mkdirSync(folder, { recursive: true })
        const temp = join(dir, '.' + randomUUID() + '.tmp')
        try {
          writeFileSync(temp, raw, { flag: 'wx' })
          linkSync(temp, path)
          added++
        } finally {
          rmSync(temp, { force: true })
        }
      }
      if (!installLook(folder, look)) continue
      ids.set(id, target)
      break
    }
  }
  return { ids, added }
}
