import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function normalizeLocalPath(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  if (/^file:\/\//i.test(text)) {
    try {
      return resolve(fileURLToPath(text))
    } catch {
      const stripped = text.replace(/^file:\/+/i, '')
      return resolve(stripped)
    }
  }
  if (/^[a-zA-Z]:[\\/]/.test(text) || text.startsWith('/')) {
    return resolve(text)
  }
  return ''
}

export function isLocalImageSource(raw: string): boolean {
  const text = String(raw || '').trim()
  return /^file:\/\//i.test(text) || /^[a-zA-Z]:[\\/]/.test(text) || text.startsWith('/')
}

export function matchesRecentLocalPath(
  recentItems: Array<{ element?: { attrs?: Record<string, unknown> } }>,
  wantedPath: string,
): boolean {
  const target = normalizeLocalPath(wantedPath).toLowerCase()
  if (!target) return false
  for (const item of recentItems) {
    const attrs = item?.element?.attrs || {}
    for (const candidate of [attrs.url, attrs.src, attrs.file, attrs.path]) {
      if (typeof candidate !== 'string' || !candidate.trim()) continue
      const norm = normalizeLocalPath(candidate).toLowerCase()
      if (norm && norm === target) return true
    }
  }
  return false
}
