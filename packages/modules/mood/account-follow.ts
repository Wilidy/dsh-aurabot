// 心情跟着账号走：同一个号（平台 + selfId）换了连接实例名后，把旧实例下的心情接过来。
// 只读旧的那份，不改它；合并结果可以重复算，结果不变。

export const MOOD_ACCOUNT = 'account'

const HISTORY_LIMIT = 200

// 把聊天里的房间标识从旧实例改到当前实例，比如 group:123#qq/旧实例 → group:123#qq/新实例。
export function rekeyChat(chatId: unknown, platform: string, botId: string): string {
  const text = String(chatId ?? '')
  const mark = `#${platform}/`
  const at = text.lastIndexOf(mark)
  return at < 0 ? text : text.slice(0, at + mark.length) + botId
}

const blank = (state) =>
  !state ||
  (!(state.history || []).length && !state.reason && !Object.keys(state.emotions || {}).length)

const SCALARS = ['value', 'at', 'reason', 'reasonAt', 'reasonChat', 'emotions', 'emotionsAt']

// target 和 sources 都是 mood.json 里的原始内容。返回合并后的心情，以及有没有变化。
export function mergeMoods(
  target: Record<string, any> | null,
  sources: Array<Record<string, any>>,
  { platform, botId }: { platform: string; botId: string },
) {
  const base = target && typeof target === 'object' ? target : {}
  const rows: Array<Record<string, any>> = sources
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      ...s,
      reasonChat: s.reasonChat ? rekeyChat(s.reasonChat, platform, botId) : s.reasonChat,
      history: (Array.isArray(s.history) ? s.history : []).map((h) =>
        h && h.chatId ? { ...h, chatId: rekeyChat(h.chatId, platform, botId) } : h,
      ),
    }))
  // 最新的那份心情说了算；当前这份还是空的（刚换连接、没聊过）就直接用旧的。
  let newest: Record<string, any> | null = blank(base) ? null : base
  for (const row of rows) {
    if (blank(row)) continue
    if (!newest || Number(row.at) > Number(newest.at)) newest = row
  }
  const next: Record<string, any> = { ...base }
  if (newest && newest !== base) {
    for (const key of SCALARS) {
      if (key in newest) next[key] = newest[key]
      else delete next[key]
    }
  }
  const seen = new Set<string>()
  const history = []
  for (const h of [base.history || [], ...rows.map((r) => r.history)].flat()) {
    if (!h || typeof h !== 'object') continue
    const id = `${h.at}|${h.from}|${h.to}|${h.reason}`
    if (seen.has(id)) continue
    seen.add(id)
    history.push(h)
  }
  history.sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
  next.history = history.slice(0, HISTORY_LIMIT)
  const before = JSON.stringify({ ...base, history: base.history || [] })
  return { state: next, changed: before !== JSON.stringify(next) }
}
