// Learn timing and form from completed social exchanges. Do not save the text.
const day = 86400_000
type Rhythm = { at: number; count: number; brief: number; expressive: number; asks: number; contact: number }
export function learnRhythm(previous: Rhythm | undefined, input: string, reply: string, at: number): Rhythm {
  if (previous && previous.at >= at) return previous
  const recent = previous && at - previous.at < 30 * day ? previous : null
  const count = Math.min(40, (recent?.count || 0) + 1)
  const step = Math.max(0.12, 1 / count)
  const blend = (field: string, value: number) => (recent?.[field] || 0) * (1 - step) + value * step
  return {
    at,
    count,
    brief: blend('brief', input.trim().length <= 22 ? 1 : 0),
    expressive: blend('expressive', /[~～!！\p{Extended_Pictographic}]/u.test(input) ? 1 : 0),
    asks: blend('asks', /[？?]/.test(reply) ? 1 : 0),
    contact: blend('contact', recent && at - recent.at < 5 * 60000 ? 1 : 0),
  }
}
export function rhythmHint(x: Rhythm | undefined, now = Date.now()) {
  if (!x || x.count < 4 || now - x.at > 30 * day) return ''
  return [
    x.brief > 0.72 ? '通常短句来回' : x.brief < 0.24 ? '愿意展开细说' : '',
    x.expressive > 0.62 ? '交流时语气较活泼' : '',
    x.asks > 0.6 ? '最近提问较多，给对方留点空间' : '',
    x.contact > 0.72 ? '对话衔接紧密' : '',
  ]
    .filter(Boolean)
    .join('，')
}
