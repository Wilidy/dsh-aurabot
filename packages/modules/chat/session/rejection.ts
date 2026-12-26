export function inputRejected(reason: any): boolean {
  if (!reason || reason.kind === 'completed') return false
  const parts: string[] = []
  const seen = new Set<object>()
  const collect = (value: any, depth = 0) => {
    if (typeof value === 'string') parts.push(value.slice(0, 2048))
    else if (value && typeof value === 'object' && depth < 5 && !seen.has(value)) {
      seen.add(value)
      for (const key of ['code', 'type', 'kind', 'message', 'param', 'target', 'error', 'failure', 'cause', 'details'])
        collect(value[key], depth + 1)
    }
  }
  collect(reason)
  const detail = parts.join(' ')
  if (/\b(?:output|completion|response)[_. -]?(?:sensitive|content|filter|blocked|moderation)|\boutput\b|输出(?:内容)?(?:违规|安全|审核)/i.test(detail)) return false
  return /\b(?:SensitiveContentDetected|Input(?:Text|Image|Video|Audio)?(?:SensitiveContentDetected|ContentRejected|ContentFilter|ModerationBlocked))\b/i.test(detail) ||
    /\b(?:input|prompt)\b.{0,64}\b(?:content_filter|content_policy_violation|blocked by (?:the )?content filter)\b/i.test(detail)
}

export interface RejectionRecord {
  failures: number
  ids: string[]
  evidence: string[]
}

export interface Batch {
  ids: string[]
  evidence: string[]
}

export function combineBatch(previous: Batch | undefined, next: Batch): Batch {
  return {
    ids: [...new Set([...(previous?.ids || []), ...next.ids].filter(Boolean).map(String).filter(id => id !== '0'))],
    evidence: [...new Set([...(previous?.evidence || []), ...next.evidence])],
  }
}
