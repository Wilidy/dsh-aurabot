import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, unlinkSync, renameSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { createScheduler } from '../../../../src/core/module/kernel/scheduler.ts'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { elementBytes, fetchGuarded } from '../../../../src/core/net/index.ts'
import { fileLimitBytes, mediaLimits } from '../../../../src/core/message/media/limits.ts'
import { fileUrl } from '../../chat-tools/file.ts'

type Entry = {
  room: string, mid: string, uid: string, kind: string, slot: number, name: string, at: number
}
type Row = Entry & { id: string, digest: string, size: number }
type Job = Entry & { element: any, controller: AbortController, weight: number }
const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const key = (e: Entry) => hash(JSON.stringify([e.room, e.mid, e.kind, e.slot])).slice(0, 24)
const remove = (file: string) => {
  try { unlinkSync(file) } catch (e) { if (e.code !== 'ENOENT') throw e }
}

export function assetStore(dir: string, getConfig, botOf, log, now = Date.now) {
  const options = () => mediaLimits(getConfig().media)
  const cutoff = () => now() - options().cacheHours * 3600000
  const queue: Job[] = []
  const pending = new Map<string, Job>()
  let active = 0, queuedBytes = 0, closed = false
  let db: DatabaseSync
  function index() {
    if (closed) throw Error('账号已切换')
    if (db) return db
    mkdirSync(dir, { recursive: true })
    const conn = new DatabaseSync(join(dir, 'index.sqlite'))
    try {
      conn.exec('CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,room TEXT,mid TEXT,uid TEXT,kind TEXT,slot INTEGER,name TEXT,at INTEGER,digest TEXT,size INTEGER);' +
        'CREATE INDEX IF NOT EXISTS recent ON assets(room,at); CREATE INDEX IF NOT EXISTS expires ON assets(at); CREATE INDEX IF NOT EXISTS refs ON assets(digest)')
    } catch (e) { conn.close(); throw e }
    db = conn
    return db
  }
  const path = (digest: string) => {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('媒体索引异常')
    return join(dir, digest)
  }
  function drop(where: string, ...params: (number | string)[]) {
    const conn = index()
    const rows = conn.prepare('DELETE FROM assets WHERE ' + where + ' RETURNING digest').all(...params)
    const used = conn.prepare('SELECT 1 FROM assets WHERE digest=? LIMIT 1')
    for (const { digest } of rows) if (!used.get(digest)) remove(path(String(digest)))
  }
  let usage: number
  function prune() {
    drop('at<=?', cutoff())
    const conn = index()
    usage = Number(conn.prepare('SELECT SUM(size) AS n FROM (SELECT size FROM assets GROUP BY digest)').get().n)
    trim()
  }
  function trim() {
    const cap = options().cacheGB * 1024 ** 3
    if (usage <= cap) return
    log.warn('媒体缓存容量已满，提前清理占用较多会话的旧文件', '')
    while (usage > cap) {
      const row = index().prepare('SELECT digest,size FROM assets WHERE room=(SELECT room FROM assets GROUP BY room ORDER BY SUM(size) DESC LIMIT 1) ORDER BY at LIMIT 1').get()
      if (!row) break
      drop('digest=?', String(row.digest))
      usage -= Number(row.size)
    }
  }
  const cleanup = () => {
    try {
      prune()
      const exists = db.prepare('SELECT 1 FROM assets WHERE digest=? LIMIT 1')
      for (const file of readdirSync(dir)) {
        if (/^[a-f0-9]{64}$/.test(file) && !exists.get(file)) remove(path(file))
        if (!active && /^[a-f0-9-]{36}\.part$/.test(file)) remove(join(dir, file))
      }
    } catch (e) { log.warn('媒体缓存清理失败', e.code || '') }
  }
  const timer = createScheduler().bind('chat', off => off, async fn => fn())
    .every('过期媒体清理', 900000, cleanup)
  const enabled = () => !closed && getConfig().enabled && options().cacheEnabled
  const allowed = (kind: string) => enabled() && (kind === 'image' || kind === 'voice' || options().cacheLarge)
  async function download(job: Job) {
    const { element, controller, weight, ...entry } = job
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
    const limit = fileLimitBytes(getConfig())
    const bot = botOf()
    const attrs = element.attrs || {}
    const src = String(attrs.url || attrs.src || attrs.file || '')
    const tmp = join(dir, randomUUID() + '.part')
    const digest = createHash('sha256')
    let size = 0
    const handle = await open(tmp, 'wx')
    const append = async (chunk: Uint8Array) => {
      signal.throwIfAborted()
      size += chunk.byteLength
      if (size > limit) throw Error('超出单文件上限')
      digest.update(chunk)
      await handle.writeFile(chunk)
    }
    try {
      try {
        const asset = /^https?:\/\//i.test(src) && await bot?.readAsset?.(src, limit)
        if (asset) await append(asset)
        else if (/^https?:\/\//i.test(src)) {
          const response = await fetchGuarded(src, { signal, timeoutMs: 60000 })
          if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
            await response.body?.cancel()
            throw Error('媒体不可下载')
          }
          const stream = response.body.getReader()
          try {
            for (;;) {
              const { value, done } = await stream.read()
              if (done) break
              await append(value)
            }
          } finally { await stream.cancel().catch(() => {}) }
        } else {
          await append(await elementBytes(src.startsWith('data:') || attrs.src ?
            { type: element.type, attrs: { url: src.replace(/^data:[^,]+;base64,/i, 'base64://') } } : element, entry.kind === 'image' ? bot : null,
            { signal, maxBytes: limit, cache: false, allowLocal: false, allowLanFile: false }))
        }
      } finally { await handle.close() }
      if (!size || signal.aborted || !allowed(entry.kind) || entry.at <= cutoff()) return
      const id = key(entry)
      const hex = digest.digest('hex')
      const conn = index()
      if (usage === undefined) prune()
      const exists = conn.prepare('SELECT 1 FROM assets WHERE digest=? LIMIT 1').get(hex)
      if (!exists) renameSync(tmp, path(hex))
      conn.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, entry.room, entry.mid,
        entry.uid, entry.kind, entry.slot, entry.name, entry.at, hex, size)
      if (!exists) usage += size
      trim()
    } finally { remove(tmp) }
  }
  function pump() {
    while (!closed && active < 3 && queue.length) {
      const job = queue.shift()!
      active++
      void (async () => {
        if (job.controller.signal.aborted || !allowed(job.kind)) return
        if (job.kind === 'file' && !job.element.attrs.url) {
          job.element.attrs.url = await fileUrl(botOf(), job.element.chat, job.element.attrs)
        }
        if (!job.controller.signal.aborted) await download(job)
      })().catch(e => log.debug?.('平台媒体暂存失败', e.code || job.kind)).finally(() => {
        pending.delete(key(job))
        active--
        queuedBytes -= job.weight
        pump()
      })
    }
  }
  function remember(msg, elements = [], at = now()) {
    if (!enabled() || !msg.messageId || !msg.userId || at <= cutoff()) return
    const add = (kind, slot, element, name = '') => {
      if (!allowed(kind)) return
      const entry = { room: msg.chatId, mid: String(msg.messageId), uid: String(msg.userId), at,
        kind, slot, name: String(name).slice(0, 160) }
      const id = key(entry)
      if (pending.has(id) || index().prepare('SELECT 1 FROM assets WHERE id=?').get(id)) return
      const weight = Object.values(element.attrs || {}).reduce<number>((n, v) => n + (typeof v === 'string' ? v.length * 2 : 0), 0)
      if (pending.size >= 128 || queuedBytes + weight > 64 * 1024 ** 2) {
        log.warn('媒体缓存队列已满，跳过新附件', kind)
        return
      }
      const job = { ...entry, element, weight, controller: new AbortController() }
      pending.set(id, job)
      queuedBytes += weight
      queue.push(job)
      pump()
    }
    try {
      msg.media?.forEach((el, i) => add('image', i + 1, el))
      const voices = elements.filter(el => el.type === 'voice')
      ;(voices.length ? voices : msg.records)?.forEach((el, i) => add('voice', i + 1, el))
      elements.filter(el => el.type === 'video').forEach((el, i) => add('video', i + 1, el))
      msg.files?.forEach((f, i) => add('file', i + 1, { attrs: { ...f }, chat: {
        kind: msg.kind, groupId: msg.groupId, userId: msg.userId,
      } }, f.name))
    } catch (e) { log.warn('媒体缓存不可用', e.code || '') }
  }
  function discard(room: string, ids?: Set<string>) {
    for (const job of pending.values())
      if (job.room === room && (!ids || ids.has(job.mid))) job.controller.abort()
    try {
      if (ids) for (const mid of ids) drop('room=? AND mid=?', room, mid)
      else drop('room=?', room)
      usage = undefined
    } catch (e) { log.warn('媒体清理失败', e.code || '') }
  }
  function list(room: string, mid = '', uid = '', before = now() + 1, id = '') {
    if (!enabled()) return []
    try {
      return (index().prepare("SELECT * FROM assets WHERE room=? AND at>? AND at<? AND (?='' OR mid=?) AND (?='' OR uid=?) AND (?='' OR id=?) ORDER BY at DESC,slot LIMIT 40")
        .all(room, cutoff(), before, mid, mid, uid, uid, id, id) as unknown as Row[]).filter(r => allowed(r.kind))
    } catch (e) {
      log.debug?.('读取媒体索引失败', e.code || '')
      return []
    }
  }
  async function read(room: string, id: string, valid = (_r: Row) => true) {
    const find = () => enabled() && index().prepare('SELECT * FROM assets WHERE room=? AND id=? AND at>?')
      .get(room, id, cutoff()) as unknown as Row
    const row = find()
    if (!row || !allowed(row.kind) || !valid(row) || row.size > fileLimitBytes(getConfig())) return
    const bytes = await readFile(path(row.digest)).catch(() => undefined)
    if (!bytes) return
    if (find()?.digest === row.digest && valid(row) && allowed(row.kind)) return { row, bytes }
  }
  return { remember, read, list, discard, cleanup, pending: () => pending.size, dispose() {
    closed = true
    timer()
    for (const job of pending.values()) job.controller.abort()
    queue.length = 0
    db?.close()
  } }
}
