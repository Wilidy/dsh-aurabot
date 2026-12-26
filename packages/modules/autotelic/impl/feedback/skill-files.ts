import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  copyFileSync,
  unlinkSync,
} from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { readJson, writeJson } from '../../../../../src/core/store/index.ts'

type MoveDocOptions = Record<string, any>

export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const LAYERS = ['memory', 'skills', 'instinct', 'archive']
export const LAYER_PRIORITY = ['instinct', 'skills', 'archive', 'memory']

export function stampOf(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, '-')
}

export function slug(text, fallback = 'note') {
  const s = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/[\u4e00-\u9fa5]/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return ID_RE.test(s) ? s : fallback
}

export const validId = (v) =>
  v !== undefined && v !== null && String(v).trim() && ID_RE.test(String(v)) ? String(v) : null

interface SkillDoc {
  meta: Record<string, any>
  id: string
  layer: string
  body: string
  file: string
}

function parseDoc(raw) {
  const meta: Record<string, any> = {}
  let body = String(raw || '').replace(/^﻿/, '')
  const m = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) continue
      const [, k, v] = kv
      if (k === 'tags')
        meta.tags = v
          .replace(/^\[|\]$/g, '')
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean)
      else if (['score', 'uses'].includes(k)) meta[k] = v.trim() === '' ? undefined : Number(v)
      else if (k === 'stale') meta.stale = v.trim() === 'true'
      else meta[k] = v.trim()
    }
    body = body.slice(m[0].length)
  }
  return { meta, body: body.trim() }
}

export function sectionOf(body, name) {
  const m = body.match(new RegExp(`##\\s*${name}[\\s\\S]*?\\n([\\s\\S]*?)(?=\\n##\\s|$)`))
  return m ? m[1].trim() : ''
}

function serialize(doc) {
  const meta = doc.meta
  const order = [
    'id',
    'title',
    'kind',
    'tags',
    'layer',
    'score',
    'uses',
    'stale',
    'createdAt',
    'promotedAt',
    'sourceSkill',
    'source',
  ]
  const rest = Object.keys(meta).filter(
    (k) => !order.includes(k) && meta[k] !== undefined && meta[k] !== '' && meta[k] !== false,
  )
  const lines = ['---']
  for (const k of [...order, ...rest]) {
    if (meta[k] === undefined || meta[k] === '' || meta[k] === false) continue
    if (Array.isArray(meta[k])) lines.push(`${k}: [${meta[k].join(', ')}]`)
    else lines.push(`${k}: ${meta[k]}`)
  }
  lines.push('---', '')
  lines.push(doc.body || '')
  return lines.join('\n') + '\n'
}

export function composeDoc({
  meta,
  content,
  origin,
  kin,
}: {
  meta: Record<string, any>
  content?: string
  origin?: string
  kin?: string
}) {
  const body = [
    `# ${meta.title || meta.id}`,
    '',
    '## 内容',
    String(content || '（待补）').trim(),
    '',
    '## 来历',
    String(origin || '（复盘片段提炼）').trim(),
    '',
    '## 熟练度',
    `score=${Number(meta.score ?? 0.5)}，uses=${Number(meta.uses ?? 0)}${meta.stale ? '，已标 stale（建议修订或归档）' : ''}。熟练度只认行动单真实复用终态，模型自评无权改分。`,
    '',
    '## 亲缘',
    String(kin || '（暂无亲缘记录）').trim(),
  ].join('\n')
  return { meta, body }
}

export function createSkillFiles(root, now, log) {
  const dirOf = (layer) => join(root, layer)
  const fileOf = (layer, id) => join(root, layer, `${id}.md`)
  const historyRoot = () => join(root, 'history', stampOf(new Date(now())))
  const indexFile = join(root, 'index.json')

  function ensure() {
    for (const l of [...LAYERS]) mkdirSync(dirOf(l), { recursive: true })
    mkdirSync(join(root, 'history'), { recursive: true })
  }

  function snapshot(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean)
    if (!list.length) return null
    try {
      const stamp = historyRoot()
      let n = 0
      for (const p of list) {
        if (!existsSync(p)) continue
        const rel = p.startsWith(root) ? p.slice(root.length).replace(/^[/\\]/, '') : basename(p)
        const target = join(stamp, rel)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(p, target)
        n++
      }
      return n ? stamp : null
    } catch (error) {
      log(`快照失败（继续主流程）：${error?.message || error}`)
      return null
    }
  }

  function readDoc(layer, id): SkillDoc | null {
    const f = fileOf(layer, id)
    if (!existsSync(f)) return null
    const { meta, body } = parseDoc(readFileSync(f, 'utf8'))
    return { meta: { ...meta, id: meta.id || id }, id: meta.id || id, layer, body, file: f }
  }

  function writeDoc(layer, doc) {
    mkdirSync(dirOf(layer), { recursive: true })
    writeFileSync(fileOf(layer, doc.meta.id), serialize(doc), 'utf8')
    touchIndex()
  }

  function listDocs(layer) {
    try {
      return readdirSync(dirOf(layer))
        .filter((f) => f.endsWith('.md'))
        .map((f) => readDoc(layer, f.replace(/\.md$/, '')))
        .filter(Boolean)
    } catch {
      return []
    }
  }

  function touchIndex() {
    try {
      const items = []
      for (const layer of LAYERS)
        for (const d of listDocs(layer)) {
          items.push({
            id: d.meta.id,
            layer,
            title: d.meta.title,
            kind: d.meta.kind,
            tags: d.meta.tags,
            score: d.meta.score,
            uses: d.meta.uses,
            stale: Boolean(d.meta.stale),
            updatedAt: d.meta.updatedAt,
          })
        }
      writeJson(indexFile, { updatedAt: now(), items })
    } catch (error) {
      log(`index.json 写不了：${error?.message || error}`)
    }
  }

  function readIndex() {
    return readJson(indexFile, { updatedAt: 0, items: [] })
  }

  function moveDoc(fromLayer, toLayer, metaPatch: MoveDocOptions = {}) {
    const doc = readDoc(fromLayer, metaPatch.id)
    if (!doc) return null
    const merged = { ...doc, meta: { ...doc.meta, ...metaPatch, layer: toLayer } }
    const { content, origin, kin } = {
      content: sectionOf(doc.body, '内容'),
      origin: sectionOf(doc.body, '来历'),
      kin: sectionOf(doc.body, '亲缘'),
    }
    writeDoc(toLayer, { meta: merged.meta, body: doc.body })
    try {
      unlinkSync(fileOf(fromLayer, metaPatch.id))
    } catch {}
    touchIndex()
    return { ...merged, content, origin, kin }
  }

  function listSnapshots() {
    try {
      return readdirSync(join(root, 'history')).sort().reverse()
    } catch {
      return []
    }
  }

  function rollback(stamp) {
    const base = join(root, 'history', String(stamp))
    if (!existsSync(base)) return { ok: false, why: '没有这个快照' }
    let n = 0
    const walk = (dir, rel) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(dir, e.name), join(rel, e.name))
        else {
          const target = join(root, rel, e.name)
          mkdirSync(dirname(target), { recursive: true })
          copyFileSync(join(dir, e.name), target)
          n++
        }
      }
    }
    walk(base, '')
    touchIndex()
    return { ok: true, restored: n }
  }

  return { ensure, snapshot, readDoc, writeDoc, listDocs, touchIndex, readIndex, moveDoc, listSnapshots, rollback }
}
