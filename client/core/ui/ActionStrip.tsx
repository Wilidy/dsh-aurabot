import type { ReactNode } from 'react'
import React, { useEffect, useId, useRef, useState } from './react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { moveMenuFocus } from './menu-focus.ts'

export function ActionStrip({ label, children, className = '' }: {
  label: string
  children: ReactNode
  className?: string
}) {
  const id = useId()
  const root = useRef(null)
  const trigger = useRef(null)
  const [open, setOpen] = useState(false)
  const close = () => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target)) setOpen(false)
    }
    const media = window.matchMedia('(max-width: 768px)')
    const reset = () => setOpen(false)
    media.addEventListener('change', reset)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      media.removeEventListener('change', reset)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  return (
    <div className="ab-action-host" ref={root} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      } else if (open && !(event.target as Element).closest('input, textarea, [role="combobox"], [role="listbox"]')) {
        moveMenuFocus(event, root.current, 'button.ab-action-icon:enabled')
      }
    }}>
      <Button variant="plain" buttonRef={trigger} className="ab-action-more" type="button" aria-label={label}
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
        </svg>
      </Button>
      <div className={'ab-action-strip ' + className} id={id} role="group" aria-label={label}
        onClickCapture={event => {
          const target = event.target
          if (!open || !(target instanceof Element)) return
          if (!target.closest('button.ab-action-icon:enabled')) return
          close()
        }}>
        {children}
      </div>
    </div>
  )
}
