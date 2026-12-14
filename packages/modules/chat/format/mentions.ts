const AT_TAG = /<at:\s*([^>\r\n]{1,256}?)\s*>/g

export function memberNames(members) {
  const byName: Map<string, Set<string>> & { ids?: Set<string> } = new Map()
  const add = (name, qq) => {
    const n = String(name || '').trim()
    if (!n) return
    if (!byName.has(n)) byName.set(n, new Set())
    byName.get(n).add(qq)
  }
  for (const m of members || []) {
    const qq = String(m.user.id ?? '')
    if (!qq) continue
    for (const raw of [m.nick, m.user.nick, m.user.name]) {
      add(raw, qq)
      add(String(raw || '').replace(/\s*[（(【\[][^）)】\]]*[）)】\]]\s*$/, ''), qq)
    }
  }
  byName.ids = new Set((members || []).map((m) => String(m.user.id ?? '')).filter(Boolean))
  return byName
}

export function resolveMember(who, byName) {
  const id = String(who || '').trim()
  if (byName.ids?.has(id)) return id
  const w = id.replace(/^@/, '')
  const hit = byName.get(w)
  if (hit) return hit.size === 1 ? [...hit][0] : ''
  return /^\d{5,}$/.test(w) || byName.ids?.has(w) ? w : ''
}

export function expandMentions(segs, members, missed = []) {
  const byName = memberNames(members)
  const out = []
  const pushText = (t) => {
    if (t) out.push({ type: 'text', attrs: { content: t } })
  }
  for (const seg of segs) {
    if (seg.type !== 'text') {
      out.push(seg)
      continue
    }
    const s = String(seg.attrs?.content ?? seg.data?.text ?? '')
    let start = 0
    let pending = ''
    for (const match of s.matchAll(AT_TAG)) {
      pending += s.slice(start, match.index)
      const qq = resolveMember(match[1], byName)
      if (qq) {
        pushText(pending)
        pending = ''
        out.push({ type: 'at', attrs: { id: qq } })
      } else {
        const name = match[1].replace(/^@/, '')
        missed.push(name)
        pending += '@' + name
      }
      start = match.index + match[0].length
    }
    pushText(pending + s.slice(start))
  }
  return out
}

export const hasMention = (text) => String(text || '').includes('<at:')
