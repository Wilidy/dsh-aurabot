import type { ReactNode } from 'react'
import React, { useRef, useState } from './react.ts'
import { Disclosure as AffectDisclosure } from '../../openaffectui/ui/Disclosure'
import { afterTransition, motionAllowed } from './interaction.ts'

export function Disclosure({ label, less, children, className = '', onToggle }: {
  label: ReactNode
  less?: ReactNode
  children: ReactNode | (() => ReactNode)
  className?: string
  onToggle?: (open: boolean) => void
}) {
  const body = useRef(null)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  React.useLayoutEffect(() => {
    if (!body.current) return
    body.current.inert = !open
    if (closing) return afterTransition(body.current, 'grid-template-rows', () => setClosing(false))
  }, [open, closing])
  return (
    <AffectDisclosure inline className={className} title={open && less ? less : label}
      open={open} panelRef={body} onOpenChange={(next, trigger) => {
        setClosing(!next && motionAllowed(trigger))
        setOpen(next)
        onToggle?.(next)
      }}>
      {(open || closing) && (typeof children === 'function' ? children() : children)}
    </AffectDisclosure>
  )
}
