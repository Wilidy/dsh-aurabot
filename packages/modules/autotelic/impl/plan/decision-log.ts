import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

type CreateDecisionLogOptions = Partial<Record<'file' | 'now', any>>

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

export function createDecisionLog({ file, now = () => Date.now() }: CreateDecisionLogOptions = {}) {
  let prevHash = ''
  let inited = false

  const chainLocks: Map<string, any> =
    (createDecisionLog as any)._locks ||
    ((createDecisionLog as any)._locks = new Map<string, any>())
  let lock = chainLocks.get(file)
  if (!lock) {
    lock = { queue: Promise.resolve() }
    if (file) chainLocks.set(file, lock)
  }

  async function initTail() {
    if (inited || !file) {
      inited = true
      return
    }
    inited = true
    let text = ''
    try {
      text = await readFile(file, 'utf8')
    } catch {
      return
    }
    const last = text
      .split('\n')
      .filter((l) => l.trim())
      .pop()
    if (!last) return
    try {
      prevHash = String(JSON.parse(last).hash || '')
    } catch {}
  }
  return {
    async append(phase, round, payload) {
      const run = async () => {
        await initTail()

        if (file) {
          try {
            const last = (await readFile(file, 'utf8'))
              .split('\n')
              .filter((l) => l.trim())
              .pop()
            const h = last ? String(JSON.parse(last).hash || '') : ''
            if (h) prevHash = h
          } catch {}
        }
        const ts = now()
        const body = JSON.stringify({ ts, phase, round, payload })
        const hash = sha256(prevHash + body)
        const line = JSON.stringify({ ts, phase, round, payload, prevHash, hash })
        if (file) {
          await mkdir(dirname(file), { recursive: true })
          await appendFile(file, line + '\n', 'utf8')
        }
        prevHash = hash
        return JSON.parse(line)
      }
      const p = lock.queue.then(run, run)
      lock.queue = p.catch(() => {})
      return p
    },

    get tail() {
      return prevHash
    },
  }
}

export async function verifyDecisionLog(file) {
  const out: Record<string, any> = { ok: true, total: 0, brokenAt: null, breaks: [] }
  let text = ''
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return out
  }
  let prev = ''
  const lines = text.split('\n').filter((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    let rec
    try {
      rec = JSON.parse(lines[i])
    } catch {
      out.ok = false
      out.brokenAt = { line: i + 1, reason: 'JSON 损坏' }
      return out
    }
    const body = JSON.stringify({
      ts: rec.ts,
      phase: rec.phase,
      round: rec.round,
      payload: rec.payload,
    })
    if (rec.prevHash !== prev) {
      out.breaks.push({ line: i + 1, reason: 'prevHash 接不上（这里开过新链段）' })
      prev = String(rec.prevHash || '')
    }
    if (rec.hash !== sha256(prev + body)) {
      out.ok = false
      out.brokenAt = { line: i + 1, reason: 'hash 对不上（内容被改）' }
      return out
    }
    prev = rec.hash
    out.total++
  }
  return out
}
