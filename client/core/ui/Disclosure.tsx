import type { ReactNode } from 'react'
import React, { useRef, useState } from './react.ts'
import { Disclosure as AffectDisclosure } from '../../openaffectui/ui/Disclosure'
import { afterTransition, motionAllowed } from './interaction.ts'

// Keep expensive controls alive only through the closing transition. Reopening
// invalidates its completion callback, including when the browser cancels it.
export function useDisclosure(initial = false) {
  const body = useRef(null)
  const [open, setOpen] = useState(initial)
  const [closing, setClosing] = useState(false)
  React.useLayoutEffect(() => {
    if (!body.current) return
    body.current.inert = !open
    if (closing) return afterTransition(body.current, 'grid-template-rows', () => setClosing(false))
  }, [open, closing])
  const change = (next: boolean, trigger: HTMLElement | null) => {
    setClosing(!next && motionAllowed(trigger))
    setOpen(next)
  }
  return { body, open, mounted: open || closing, change }
}

export function Disclosure({ label, less, children, className = '', onToggle }: {
  label: ReactNode
  less?: ReactNode
  children: ReactNode | (() => ReactNode)
  className?: string
  onToggle?: (open: boolean) => void
}) {
  const { body, open, mounted, change } = useDisclosure()
  return (
    <AffectDisclosure inline className={className} title={open && less ? less : label}
      open={open} panelRef={body} onOpenChange={(next, trigger) => {
        change(next, trigger)
        onToggle?.(next)
      }}>
      {mounted && (typeof children === 'function' ? children() : children)}
    </AffectDisclosure>
  )
}
