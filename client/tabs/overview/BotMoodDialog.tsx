import { FlowNumber } from '../../core/ui/CountText.tsx'
import React, { useEffect, useRef } from '../../core/ui/react.ts'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { AccountFace } from '../../core/ui/AccountFace.tsx'
import type { BotMoodRow } from '../../core/ui/bot-mood.ts'
import { MoodHistory } from '../../core/ui/MoodHistory.tsx'

export function BotMoodDialog({ row, close }: { row: BotMoodRow; close: () => void }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    el.showModal()
    return () => el.close()
  }, [])
  const { mood } = row
  return (
    <DialogSurface className="ab-dialog ab-mood-detail" elementRef={ref} aria-label={row.displayName + '的心情'}
      onClose={close} onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <div>
        <header>
          <AccountFace row={row} />
          <h3>{row.displayName}</h3>
          <Button variant="plain" type="button" className="ab-ibtn" aria-label="关闭心情详情" onClick={() => ref.current?.close()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </Button>
        </header>
        <div className="ab-ov-mood-head"><b>{mood.label}</b><span><FlowNumber value={mood.value} /> / 100</span></div>
        <div className="ab-ov-mood-bar"><i style={{ width: mood.value + '%' }} /></div>
        {mood.reason && <p className="ab-muted">{mood.reason}</p>}
        {mood.emotionsItems.map(item => (
          <div className="ab-mood-detail-item" key={item.key}>
            <span>{item.label || item.key}</span>
            <span className="ab-ov-mood-bar"><i style={{ width: Math.round(item.value * 100) + '%' }} /></span>
            <span><FlowNumber value={Math.round(item.value * 100) + '%'} /></span>
          </div>
        ))}
        <h4>最近的心情变化</h4>
        <MoodHistory bot={row} />
      </div>
    </DialogSurface>
  )
}
