import React from './react.ts'
import type { BotMoodRow } from './bot-mood.ts'

export function AccountFace({ row }: { row: BotMoodRow }) {
  const label = [row.displayName, row.platformText, row.statusText].join(' · ')
  return (
    <span className="account-face" data-online={row.isOnline || undefined} role="img" aria-label={label}>
      <b aria-hidden>{Array.from(row.displayName)[0] || '?'}</b>
      {row.avatar && (
        <img key={row.avatar} src={row.avatar} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.hidden = true }} />
      )}
    </span>
  )
}
