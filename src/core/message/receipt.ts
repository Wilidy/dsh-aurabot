import { acknowledged } from '../bot/send-events.ts'

export function reallySent(receipt: unknown): boolean {
  if (!acknowledged(receipt) || receipt == null) return false
  if (Array.isArray(receipt)) return receipt.some(reallySent)
  if (typeof receipt === 'object') {
    const result = receipt as { id?: unknown; message_id?: unknown; ok?: boolean }
    return reallySent(result.id ?? result.message_id ?? result.ok === true)
  }
  if (typeof receipt === 'string') return Boolean(receipt) && !receipt.startsWith('sim-')
  return typeof receipt === 'number' || receipt === true
}

// In-memory only. Keys follow the actual objects, never a room, timestamp or reusable message ID.
// No data is inserted into plugin arguments, prompts, session storage or the polling response.
type Receipt = string[]
const links = new WeakMap<object, Receipt[]>()

export function beginReceipt(message: object, row: object) {
  const receipts: Receipt[] = [[]]
  links.set(row, receipts)
  links.set(message, receipts)
}

export function linkReceipt(from: object, to: object, merge = false) {
  const source = links.get(from)
  if (!source || !to || typeof to !== 'object') return
  const previous = merge && links.get(to)
  if (!previous) links.set(to, source)
  else if (previous !== source) links.set(to, [...new Set([...previous, ...source])].slice(-500))
}

// Only pass UI labels from fixed, internal branches. Never pass raw errors, model text or hook output.
export function recordStep(key: object, label: string): undefined {
  const receipts = links.get(key)
  if (!receipts) return
  for (const steps of receipts) {
    if (steps.at(-1) === label) continue
    if (steps.length >= 12) steps.splice(1, 1)
    steps.push(label)
  }
}

export function readReceipt(row: object) {
  const steps = links.get(row)?.[0]
  return steps?.length ? { steps: [...steps] } : {}
}

export function recordDelivery(key: object, result: any) {
  if (result?.failed) recordStep(key, result.sent ? '部分发送失败' : '发送失败')
  else if (result?.sent) recordStep(key, '回复已发送')
  else if (result?.silent) recordStep(key, '本轮没有发送回复')
}
