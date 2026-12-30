import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { redact } from '../../../../src/core/support/log/redact.ts'
import type { Task } from './task-state.ts'

const entryLimit = 2048
export function journalPath(file: string, task: Task) {
  const name = createHash('sha256')
    .update(JSON.stringify([task.id, task.child, task.login, task.sid]))
    .digest('hex')
  return join(file + '.history', name)
}

function journalEntry(event) {
  const m = event.data?.message ?? event.data
  const body = () =>
    redact(
      (Array.isArray(m?.content) ? m.content : [])
        .filter((b) => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text.slice(0, entryLimit))
        .join('\n')
        .slice(0, entryLimit),
    )
  if (event.type === 'tool/call')
    return { type: '请求工具', name: String(m.name || '').slice(0, 100), id: m.callId }
  if (event.type === 'tool/result')
    return {
      type: m.isError ? '工具返回错误' : '工具已返回',
      name: m.name || m.toolName,
      id: m.toolCallId || m.callId,
      text: body(),
    }
  if (event.type === 'assistant/message') {
    const text = body()
    if (text) return { type: '工作会话记录', text }
  }
  if (event.type === 'checkpoint') return { type: '检查点', text: redact(m.text).slice(0, entryLimit) }
}

export function workJournal(file: string, log) {
  function record(task: Task, event) {
    const entry = journalEntry(event)
    if (!entry) return
    const path = journalPath(file, task) + '.jsonl'
    try {
      if (!existsSync(path)) mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      else if (statSync(path).size > 2 * 1024 * 1024) {
        task.truncated = true
        return
      }
      appendFileSync(path, JSON.stringify({ at: Date.now(), ...entry }) + '\n', { mode: 0o600 })
    } catch (e) {
      task.truncated = true
      log.warn('无法记录工作进度', task.id, e.message)
    }
  }
  function recent(t: Task, offset = 0, limit = 12) {
    const path = journalPath(file, t) + '.jsonl'
    if (!existsSync(path)) return []
    const rows = readFileSync(path, 'utf8').trimEnd().split('\n')
    const end = Math.max(0, rows.length - offset)
    return rows.slice(Math.max(0, end - limit), end).flatMap((row) => {
      try {
        return [JSON.parse(row)]
      } catch {
        return []
      }
    })
  }
  function page(chain: Task[], offset = 0, limit = 12) {
    const rows = []
    for (const task of chain) {
      const items = recent(task, 0, offset + limit)
      const end = Math.max(0, items.length - offset)
      offset = Math.max(0, offset - items.length)
      rows.unshift(...items.slice(Math.max(0, end - limit + rows.length), end))
      if (rows.length >= limit) break
    }
    return rows
  }
  function resume(t: Task, chain = [t]) {
    const rows = page(chain)
    let available = 3800
    for (const entry of rows.reverse()) {
      if (!entry.text) continue
      entry.text = entry.text.slice(0, Math.min(available, 800))
      available -= entry.text.length
    }
    return {
      进度: t.progress,
      已记录文件变更: chain.reduce((sum, x) => sum + (x.changesDone || 0), 0),
      可能漏记: chain.some((x) => x.truncated),
      上次反馈: redact(t.evidence).slice(0, 480),
      最近执行记录: rows.reverse(),
    }
  }
  function forget(t: Task) {
    for (const suffix of ['.jsonl', '.changes']) {
      const path = journalPath(file, t) + suffix
      try {
        if (existsSync(path)) unlinkSync(path)
      } catch (e) {
        log.warn('清理工作记录失败', t.id, e.message)
      }
    }
  }
  return { record, page, resume, forget }
}
