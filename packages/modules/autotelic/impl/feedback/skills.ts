import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { formatLocalTimestamp } from '../../../../../src/core/support/time/local-clock.ts'
import {
  LAYERS,
  LAYER_PRIORITY,
  stampOf,
  slug,
  validId,
  sectionOf,
  composeDoc,
  createSkillFiles,
} from './skill-files.ts'

export { createSkills, writeUserModule } from './user-modules.ts'

type CreateSkillStoreOptions = Partial<Record<'now' | 'distill' | 'personaFile' | 'log', any>>

type CheckPromotionOptions = Partial<Record<'fromOutcome' | 'failed', any>>
type ReviseOptions = Partial<Record<'content' | 'title', any>>
type ResolveMethodOptions = Partial<Record<'kind' | 'keywords' | 'text' | 'want', any>>

export function createSkillStore(root, opts: CreateSkillStoreOptions = {}) {
  const now = opts.now || (() => Date.now())
  const distill = opts.distill || null
  const personaFile = opts.personaFile || null
  const log = opts.log || (() => {})

  const { ensure, snapshot, readDoc, writeDoc, listDocs, touchIndex, readIndex, moveDoc, listSnapshots, rollback } =
    createSkillFiles(root, now, log)

  async function ingestReflection(artifact) {
    if (!artifact || typeof artifact !== 'object') return { ok: false, why: '复盘产物不是对象' }
    const a = artifact
    const text = firstText(a, [
      'lesson',
      'text',
      'summary',
      'content',
      'observation',
      'note',
      'body',
    ])
    const topic = firstText(a, ['tag', 'topic', 'theme', 'subject', 'kind', 'category'])
    const title =
      firstText(a, ['intentTitle', 'title', 'name']) ||
      (topic || text || '').slice(0, 30) ||
      '复盘片段'
    const id =
      validId(a.skillId) ||
      validId(a.roundId) ||
      slug(
        a.roundId || a.ticketId || topic || title,
        `ref-${stampOf(new Date(now())).slice(0, 16).toLowerCase()}`,
      )

    const prev = readDoc('memory', id)
    const createdAt = prev?.meta?.createdAt || Number(a.ts) || now()
    const content = prev
      ? `${sectionOf(prev.body, '内容')}\n- ${text || JSON.stringify(a).slice(0, 400)}`
      : text || JSON.stringify(a).slice(0, 400)
    const evidence = Array.isArray(a.evidence) && a.evidence.length ? a.evidence.map(String) : []
    const origin = evidence.length
      ? `出处观察：${evidence.join('、')}${a.ticketId ? `（行动单 ${a.ticketId}）` : ''}`
      : firstText(a, ['origin', 'source', 'why']) ||
        (prev && sectionOf(prev.body, '来历')) ||
        `复盘产物于 ${formatLocalTimestamp(createdAt)} 落入（无出处观察 id，宁存勿丢）`
    const tags = Array.isArray(a.tags) && a.tags.length ? a.tags.map(String) : topic ? [topic] : []
    const doc = composeDoc({
      meta: {
        id,
        title: prev?.meta?.title || title,
        kind: topic || prev?.meta?.kind,
        tags: [...new Set([...(prev?.meta?.tags || []), ...tags])],
        layer: 'memory',
        score: prev?.meta?.score ?? 0.5,
        uses: prev?.meta?.uses ?? 0,
        createdAt,
        updatedAt: now(),
        ticketId: a.ticketId,
        roundId: a.roundId,
        finalStatus: a.finalStatus,
        ownerResponse: a.ownerResponse,
        source: 'reflection',
      },
      content,
      origin,
    })
    try {
      writeDoc('memory', doc)
    } catch (error) {
      return { ok: false, why: `写不了：${error?.message || error}` }
    }
    const promoted = await tryMaybePromote(id)
    return { ok: true, id, promoted }
  }

  const firstText = (a, keys) => {
    for (const k of keys) {
      const v = a[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
      if (Array.isArray(v) && v.length && typeof v[0] === 'string') return v.join('；')
    }
    return ''
  }

  async function recordOutcome(a, b, c) {
    const o = typeof a === 'object' && a !== null ? a : { skillId: a, status: b, ownerResponse: c }
    const status = String(o.status || '').toLowerCase()
    if (!['done', 'failed', 'aborted'].includes(status))
      return { ok: false, why: `终态「${o.status}」不认（只认 done/failed/aborted）` }
    void o.score

    const failed =
      status === 'failed' ||
      ['ignored', 'perfunctory'].includes(String(o.ownerResponse || '').toLowerCase())
    if (status === 'aborted') return { ok: true, why: 'aborted 不计分不计次' }

    const id = o.skillId
      ? String(o.skillId)
      : o.tag || o.kind
        ? findIdByTopic(o.tag || o.kind)
        : null
    if (!id) return { ok: false, why: '没有 skillId/tag，这笔终态落不到任何条目上' }
    for (const layer of LAYER_PRIORITY) {
      const doc = readDoc(layer, id)
      if (!doc) continue
      const before = { score: doc.meta.score ?? 0.5, uses: doc.meta.uses ?? 0 }
      const after = {
        score: Math.max(-1, Math.min(1, failed ? before.score - 0.2 : before.score + 0.1)),
        uses: before.uses + 1,
      }
      const stale = after.score < 0.3 && after.uses >= 3
      const files = [doc.file]

      const patch = {
        score: Number(after.score.toFixed(4)),
        uses: after.uses,
        stale: stale || undefined,
        updatedAt: now(),
      }
      if (layer === 'instinct' || layer === 'archive') {
        writeDoc(layer, { meta: { ...doc.meta, ...patch }, body: doc.body })
        touchIndex()
        return { ok: true, stale }
      }
      snapshot(files)
      writeDoc(layer, { meta: { ...doc.meta, ...patch }, body: doc.body })
      const promoted = await tryMaybePromote(id, { fromOutcome: true, failed })
      touchIndex()
      return { ok: true, promoted, stale }
    }

    if (o.tag || o.kind) {
      await ingestReflection({
        topic: o.tag || o.kind,
        text: `行动单真实复用终态 ${status}，立为候选经验`,
        id: undefined,
      })
      return { ok: true, why: '库里没有同名条目，已按终态立了候选记忆' }
    }
    return { ok: false, why: '库里没有这个条目' }
  }

  function findIdByTopic(topic) {
    const t = String(topic || '').toLowerCase()
    for (const layer of LAYERS) {
      const hit = listDocs(layer).find(
        (d) =>
          d.meta.kind === t || (d.meta.tags || []).map((x) => String(x).toLowerCase()).includes(t),
      )
      if (hit) return hit.meta.id
    }
    return null
  }

  let promotionTail = Promise.resolve()

  function queuePromotion(work) {
    const pending = promotionTail.then(work).catch((error) => {
      log(`晋升检查失败：${error?.message || error}`)
      return null
    })
    promotionTail = pending
    return pending
  }

  async function tryMaybePromote(id, options?) {
    return (await queuePromotion(() => checkPromotion(id, options))) || []
  }

  async function checkPromotion(
    memoryId,
    { fromOutcome = false, failed = false }: CheckPromotionOptions = {},
  ) {
    const promoted = []
    const seed = readDoc('memory', memoryId)
    if (seed) {
      const topic = seed.meta.kind || (seed.meta.tags || [])[0]
      const sameTopic = topic
        ? listDocs('memory').filter(
            (d) => d.meta.kind === topic || (d.meta.tags || []).includes(topic),
          )
        : [seed]
      const reuseSuccess = fromOutcome === true && !failed
      if (sameTopic.length >= 3 || reuseSuccess) {
        const p = await promoteMemoryToSkill(sameTopic.length >= 3 ? sameTopic : [seed])
        if (p) promoted.push(`memory→skills:${p}`)
      }
    }

    for (const id of new Set(
      [memoryId, ...promoted.map((p) => p.split(':')[1] || '')].filter(Boolean),
    )) {
      const s = readDoc('skills', id)
      if (s && (s.meta.uses ?? 0) >= 5 && (s.meta.score ?? 0) >= 0.8) {
        const p = promoteSkillToInstinct(id)
        if (p) promoted.push(`skills→instinct:${id}`)
      }
    }
    return promoted
  }

  async function promoteMemoryToSkill(entries) {
    if (!entries.length) return null
    const files = entries.map((e) => e.file)
    snapshot(files)
    const topic = entries[0].meta.kind || (entries[0].meta.tags || [])[0] || entries[0].meta.id
    let distilled = null
    try {
      distilled = distill
        ? await distill(
            entries.map((e) => ({
              id: e.meta.id,
              title: e.meta.title,
              kind: e.meta.kind,
              tags: e.meta.tags,
              content: sectionOf(e.body, '内容'),
              origin: sectionOf(e.body, '来历'),
            })),
          )
        : null
    } catch (error) {
      log(`提炼调用失败，走模板兜底：${error?.message || error}`)
    }

    if (entries.some((entry) => readDoc('memory', entry.meta.id)?.body !== entry.body)) return null
    const first = Array.isArray(distilled) ? distilled[0] : null
    const id =
      validId(first?.id) ||
      slug(topic, '') ||
      validId(entries[0].meta.id) ||
      `skill-${stampOf(new Date(now())).slice(8, 20).toLowerCase()}`
    const meta = {
      id,
      title: String(first?.title || entries[0].meta.title || topic).slice(0, 80),
      kind: topic,
      tags: [
        ...new Set(
          [...(first?.tags || entries.flatMap((e) => e.meta.tags || [])), topic].filter(Boolean),
        ),
      ],
      layer: 'skills',
      score: 0.5,
      uses: 0,
      createdAt: now(),
      updatedAt: now(),
      sourceSkill: entries.map((e) => e.meta.id).join(','),
      source: 'promoted:memory',
    }
    const doc = composeDoc({
      meta,
      content: first?.content || mergeContents(entries),
      origin: `由记忆层 ${meta.sourceSkill} 于 ${formatLocalTimestamp(now())} 提炼晋升（同主题 ${entries.length} 条或真实复用成功）`,
      kin: `亲缘记忆：${meta.sourceSkill}`,
    })
    try {
      writeDoc('skills', doc)
    } catch (error) {
      log(`技能层写不了：${error?.message || error}`)
      return null
    }

    for (const e of entries) {
      try {
        unlinkSync(e.file)
      } catch {}
    }
    touchIndex()
    return id
  }

  const mergeContents = (entries) =>
    entries.map((e) => `- ${sectionOf(e.body, '内容').split('\n')[0]}`).join('\n')

  function promoteSkillToInstinct(skillId) {
    const doc = readDoc('skills', skillId)
    if (!doc) return null
    snapshot([doc.file, ...(personaFile && existsSync(personaFile) ? [personaFile] : [])])
    moveDoc('skills', 'instinct', {
      id: skillId,
      layer: 'instinct',
      promotedAt: now(),
      updatedAt: now(),
      source: doc.meta.source,
    })
    touchIndex()
    if (personaFile)
      writeInstinctAddon(personaFile, doc.meta.id, doc.meta.title, sectionOf(doc.body, '内容'))
    return skillId
  }

  const ADDON_START = (id) => `<!-- instinct:${id} start -->`
  const ADDON_END = `<!-- instinct:end -->`

  function addonText(id, title, content) {
    return [
      ADDON_START(id),
      `【本能·${title}】（本段由本能层自动晋升写入，score/uses 见技能库 instinct/）`,
      String(content || '').trim(),
      ADDON_END,
    ].join('\n')
  }

  function writeInstinctAddon(file, id, title, content) {
    try {
      const prev = existsSync(file) ? readFileSync(file, 'utf8') : ''
      const re = new RegExp(
        `${ADDON_START(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${ADDON_END}\\n?`,
        'g',
      )
      const next = prev.replace(re, '').trimEnd() + '\n\n' + addonText(id, title, content) + '\n'
      writeFileSync(file, next, 'utf8')
    } catch (error) {
      log(`人格卡附加段写不了（只影响附加段）：${error?.message || error}`)
    }
  }

  function stripInstinctAddons(file) {
    if (!existsSync(file)) return false
    const raw = readFileSync(file, 'utf8')
    const next = raw.replace(
      new RegExp(`<!-- instinct:[^\\n]*start -->[\\s\\S]*?<!-- instinct:end -->\\n?`, 'g'),
      '',
    )
    if (next === raw) return false
    writeFileSync(file, next, 'utf8')
    return true
  }

  function suggestStale() {
    return LAYERS.flatMap((l) => listDocs(l))
      .filter(
        (d) => (d.meta.score ?? 0.5) < 0.3 && (d.meta.uses ?? 0) >= 3 && d.layer !== 'archive',
      )
      .map((d) => ({
        id: d.meta.id,
        layer: d.layer,
        score: d.meta.score,
        uses: d.meta.uses,
        advice: '建议修订（先快照）或归档保历史',
      }))
  }

  function archive(id) {
    for (const layer of LAYER_PRIORITY) {
      if (layer === 'archive') continue
      const doc = readDoc(layer, id)
      if (!doc) continue
      snapshot([doc.file])
      moveDoc(layer, 'archive', { id, archivedAt: now(), updatedAt: now() })
      if (layer === 'instinct' && personaFile) {
        snapshot([personaFile])
        stripInstinctAddons(personaFile)
      }
      touchIndex()
      return { ok: true, from: layer }
    }
    return { ok: false, why: '没有这个条目' }
  }

  function revise(id, { content, title }: ReviseOptions = {}) {
    for (const layer of LAYERS) {
      const doc = readDoc(layer, id)
      if (!doc) continue
      snapshot([doc.file])
      const kin = sectionOf(doc.body, '亲缘')
      const meta = {
        ...doc.meta,
        title: title || doc.meta.title,
        updatedAt: now(),
        stale: undefined,
      }
      const body = composeDoc({
        meta,
        content: content || sectionOf(doc.body, '内容'),
        origin: sectionOf(doc.body, '来历'),
        kin,
      }).body
      writeDoc(layer, { meta, body })
      if (layer === 'instinct' && personaFile)
        writeInstinctAddon(personaFile, id, meta.title, content || sectionOf(body, '内容'))
      touchIndex()
      return { ok: true }
    }
    return { ok: false, why: '没有这个条目' }
  }

  function resolveMethod(tag, want: ResolveMethodOptions = {}) {
    const pool = [...listDocs('instinct'), ...listDocs('skills')].filter(
      (d) => d.layer !== 'archive',
    )
    const wantKind = String(want.kind || tag || '').toLowerCase()

    const exact = pool
      .filter((d) => (d.meta.kind || '').toLowerCase() === wantKind)
      .sort((a, b) => (b.meta.score ?? 0) - (a.meta.score ?? 0))[0]
    if (exact) return { mode: 'kind', doc: exact }

    const words = [
      ...(Array.isArray(want.keywords) ? want.keywords : []),
      String(want.text || want.want || ''),
    ]
      .flatMap((s) =>
        String(s || '')
          .toLowerCase()
          .split(/[\s，。,.;；、]+/),
      )
      .filter((w) => w.length >= 2)
    if (words.length) {
      const scored = pool
        .map((d) => {
          const hay =
            `${(d.meta.tags || []).join(' ')} ${d.meta.title || ''} ${d.meta.kind || ''} ${d.body}`.toLowerCase()
          return { d, n: words.filter((w) => hay.includes(w)).length }
        })
        .sort((a, b) => b.n - a.n)[0]
      if (scored && scored.n > 0) return { mode: 'match', doc: scored.d }
    }

    return null
  }

  ensure()
  touchIndex()
  return {
    ingestReflection,
    recordOutcome,
    promoteMemoryToSkill: (entries) =>
      queuePromotion(() =>
        promoteMemoryToSkill(
          entries.map((entry) => readDoc('memory', entry.meta.id)).filter(Boolean),
        ),
      ),
    promoteSkillToInstinct,
    suggestStale,
    archive,
    revise,
    listSnapshots,
    rollback,
    resolveMethod,
    get: (id) => {
      for (const l of LAYER_PRIORITY) {
        const d = readDoc(l, id)
        if (d) return d
      }
      return null
    },
    list: (layer) => (LAYERS.includes(layer) ? listDocs(layer) : LAYERS.flatMap(listDocs)),
    index: readIndex,
    addonText,
    stripInstinctAddons,
  }
}
