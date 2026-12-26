import { createHash } from 'node:crypto'
import type { PromptEntry, PromptKind } from '../../../types/plugin/ctx.ts'

export type PromptBlock = {
  kind: PromptKind
  name: string
  read: (where: any) => string
}

export function promptBlock(owner: string, kind: PromptKind, id: string, entry: PromptEntry): PromptBlock {
  if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(id) || typeof id !== 'string')
    throw new Error('提示词需要稳定的分区 ID')
  if (typeof entry !== 'string' && typeof entry !== 'function')
    throw new Error('提示词需要文本或同步回调')
  return {
    name: 'aurabot:' + encodeURIComponent(owner) + ':' + kind + ':' + id,
    kind,
    read(where) {
      const value = typeof entry === 'function' ? entry(where) : entry
      return (Array.isArray(value) ? value : [value])
        .map((item) => typeof item === 'string' ? item.trim() : '')
        .filter(Boolean)
        .join('\n\n')
    },
  }
}

export function createPromptSnapshot() {
  const values = new Map<string, { hash: string; text: string }>()
  let combined: string | undefined
  return {
    keep(names: string[]) {
      const active = new Set(names)
      for (const name of values.keys()) if (!active.has(name)) {
        values.delete(name)
        combined = undefined
      }
    },
    update(name: string, text: string) {
      const hash = createHash('sha256').update(text).digest('hex')
      if (values.get(name)?.hash === hash) return false
      values.set(name, { hash, text })
      combined = undefined
      return true
    },
    text() {
      return combined ??= [...values.values()].map((entry) => entry.text).filter(Boolean).join('\n\n')
    },
  }
}
