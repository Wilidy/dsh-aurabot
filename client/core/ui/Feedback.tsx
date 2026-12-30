import type { ReactNode } from 'react'
import React, { useEffect, useRef, useState } from './react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import type { createFeedback, Notice } from './feedback-channel.ts'
import { playMotion } from './interaction.ts'

const symbols = {
  ok: 'm5 12 5 5L20 7',
  err: 'M8 8l8 8m0-8-8 8',
  warn: 'M12 6v7m0 4v.2',
  info: 'M12 11v6m0-10v.2',
}

export function FeedbackItem({ kind, children, close, duration, className = '', closeLabel = '关闭提示' }: {
  kind: Notice['kind']; children: ReactNode; close: () => void; duration: number
  className?: string; closeLabel?: string
}) {
  const ref = useRef(null)
  const [hovered, hover] = useState(false)
  const [focused, focus] = useState(false)
  const exiting = useRef(false)
  const dismiss = () => {
    if (exiting.current) return
    exiting.current = true
    const animation = playMotion(ref.current, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-6px) scale(.98)' }],
      { duration: 145, fill: 'forwards' })
    if (animation) void animation.finished.then(close, close)
    else close()
  }
  useEffect(() => {
    if (hovered || focused) return
    const timer = setTimeout(dismiss, duration)
    return () => clearTimeout(timer)
  }, [hovered, focused, duration])
  return <div ref={ref} className={['ab-toast', kind, className].filter(Boolean).join(' ')} data-ui="toast"
    role={kind === 'err' ? 'alert' : 'status'} aria-atomic="true"
    onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}
    onFocus={() => focus(true)} onBlur={event => focus(event.currentTarget.contains(event.relatedTarget))}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); dismiss() } }}>
    <svg className="ab-feedback-icon" width="20" height="20" aria-hidden="true" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d={symbols[kind]} />
    </svg>
    {children}
    <Button variant="plain" className="ab-feedback-close" type="button" aria-label={closeLabel} onClick={dismiss}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round"><path d="m4 4 8 8m0-8-8 8" /></svg>
    </Button>
  </div>
}

export function Feedback({ channel, children }: { channel: ReturnType<typeof createFeedback>; children?: ReactNode }) {
  const [list, setList] = useState(channel.read)
  useEffect(() => channel.subscribe(setList), [channel])
  return <div className="ab-feedback" data-ui="feedback">
    {children}
    {list.map((item: Notice) => <FeedbackItem key={item.id} kind={item.kind}
      close={() => channel.dismiss(item.id)} duration={item.action ? 8000 : item.kind === 'err' ? 7500 : 3500}>
      <span className="ab-feedback-text">{item.text}{item.action && <Button type="button" variant="plain" className="ab-notice-action"
        onClick={() => { channel.dismiss(item.id); void item.action.run() }}>{item.action.label}</Button>}</span>
    </FeedbackItem>)}
  </div>
}
