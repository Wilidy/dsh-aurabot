import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveTags } from './impl/feedback/tags.ts'
import { isOwnerRoom, isSandboxRoom } from '../../../src/core/config/owners.ts'

export function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
function writeJsonSafe(file, value) {
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify(value), 'utf8')
  } catch {}
}

export function createObservationFeedback({ own, observe, ctx, hub, scopeOf, ctxOf, note }) {
  function recordParked(p) {
    const file = own('parked.json')
    const list = readJsonSafe(file, [])
    const at = Date.now()
    const entry = {
      title: String(p.title || '').slice(0, 120),
      tag: String(p.tag || ''),
      evidence: Array.isArray(p.evidence) ? p.evidence : [],
      gateWhy: String(p.gateWhy || '').slice(0, 160),
      parkedAt: at,
    }

    const revive = []
    const keep = []
    for (const e of [...list, entry]) {
      if (at - (e.parkedAt || 0) >= 90 * 24 * 3600_000) revive.push(e)
      else keep.push(e)
    }
    writeJsonSafe(file, keep.slice(-50))
    const tagOf = (t) => (isValidParkTag(t) ? t : '未完成')
    for (const e of revive) {
      observe.append({
        source: 'note',
        tag: tagOf(e.tag),
        text: `这个念头挂了 90 天，重新想想：${e.title}`,
        salience: 0.9,
      })
    }
    observe.append({
      source: 'note',
      tag: tagOf(entry.tag),
      text: `有个念头被自己挂起了（等换个时机或主人松口）：${entry.title}`,
      salience: 0.8,
    })
  }
  function isValidParkTag(tag) {
    try {
      return resolveTags((...p) => ctx.dataDir(...p)).includes(tag)
    } catch {
      return false
    }
  }

  const keywordsOf = (text) =>
    String(text || '')
      .split(/[，。！？、；：,.!?;:\s（）()"「」''—…]+/)
      .map((s) => s.trim())
      .filter((s) => [...s].length >= 2)
  function ownerMessages() {
    if (!ctx.chat.owner()) return []
    const allowed = new Map<string, boolean>()
    try {
      return hub.chatLogDays().slice(-2).flatMap(day => hub.chatLogOf(day)).filter(row => {
        if (!row?.chatId || row.forgottenAt || row.who === 'bot' || isSandboxRoom(row.chatId)) return false
        const key = JSON.stringify([row.chatId, row.selfId, row.personaId])
        if (!allowed.has(key)) allowed.set(key, isOwnerRoom(ctx.root.config, row.chatId) && !!scopeOf(row.chatId, row))
        return allowed.get(key)
      })
    } catch {
      return []
    }
  }
  function scanOwnerReplies() {
    const c = ctxOf()
    const windows = c.feedback.snapshot().windows
    if (!windows.length) return
    const entries = ownerMessages()
    for (const w of windows) {
      const replies = entries.filter(e => (Number(e.t) || 0) >= w.at)
      if (!replies.length) continue

      const kws = keywordsOf(w.text || '')
      const related = replies.filter((e) => {
        const t = String(e.text || '')
        return kws.some((k) => t.includes(k))
      })
      if (!related.length) continue
      const last = related[related.length - 1]
      const text = String(last.text || '').trim()
      const perfunctory =
        text.length < 6 || /^(嗯+|哦+|好+|行+|噢+|哈+|6+|666+)[。！~\s]*$/i.test(text)
      c.feedback.recordResponse(w.id, perfunctory ? 'perfunctory' : 'replied')
    }
  }

  function scanParkMentions() {
    const c = ctxOf()
    const park = c.feedback.snapshot().park || {}
    const tags = Object.keys(park)
    if (!tags.length) return
    const ownerMsgs = ownerMessages()
    for (const tag of tags) {
      const sinceAt = park[tag]?.at || 0
      const hit = ownerMsgs.find(
        (e) => (Number(e.t) || 0) >= sinceAt && String(e.text || '').includes(tag),
      )
      if (hit) {
        c.feedback.resume(tag, 'mention')
        note({
          kind: 'autotelic/resume-mention',
          args: { tag },
          outcome: `主人主动提及相关话题，${tag} 解封`,
        })
      }
    }
  }

  return { recordParked, scanOwnerReplies, scanParkMentions }
}
