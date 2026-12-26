import React, { useEffect, useState } from './react.ts'
import { get } from '../api/api.ts'
import { timeAgo } from './format.ts'
import type { BotMoodRow } from './bot-mood.ts'

type Change = { at: number; from: number; to: number; reason?: string }

export function MoodHistory({ bot }: { bot?: BotMoodRow | null }) {
  const key = bot
    ? '?platform=' + encodeURIComponent(bot.platform) + '&botId=' + encodeURIComponent(bot.botId)
    : ''
  const [result, setResult] = useState(null as { key: string; history?: Change[] } | null)
  useEffect(() => {
    let active = true
    get('/mood/history' + key).then(data => {
      if (active) setResult({ key, history: data?.ok && Array.isArray(data.history) ? data.history : undefined })
    }).catch(() => { if (active) setResult({ key }) })
    return () => { active = false }
  }, [key])
  if (result?.key !== key) return <p className="ab-muted ab-small" role="status">正在读取心情记录…</p>
  if (!result.history) return <p className="ab-muted ab-small" role="status">暂时无法读取心情记录</p>
  if (!result.history.length) return <p className="ab-muted ab-small">还没有心情变化记录</p>
  return (
    <div className="ab-list history">
      {result.history.slice(0, 6).map((entry, i) => (
        <div key={i} className="ab-li">
          <div className="meta">{timeAgo(entry.at)}</div>
          <div className="body">
            {(entry.to >= entry.from ? '↑ ' : '↓ ') + entry.from + ' → ' + entry.to}
            {entry.reason && <span className="ab-muted ab-small">{'  ' + entry.reason}</span>}
          </div>
        </div>
      ))}
    </div>
  )
}
