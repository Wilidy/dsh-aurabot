import React from './ui/react.ts'
import { Button } from '../openaffectui/ui/Button.tsx'
import { useEffect, useRef, useState } from './ui/react.ts'

export function MoreApps({
  onExpand,
  entry = null,
  label = '更多',
  icon = null,
  badge = null,
  children,
  active,
  route,
}: {
  onExpand?: () => void
  entry?: any
  label?: string
  icon?: any
  badge?: any
  children: any
  active: boolean
  route: string
}) {
  const row = useRef(null),
    trigger = useRef(null),
    panel = useRef(null),
    timer = useRef(null)
  const [open, setOpen] = useState(false)
  const cancelClose = () => clearTimeout(timer.current)
  const pinned = useRef(false)
  const hide = () => {
    pinned.current = false
    cancelClose()
    panel.current?.hidePopover()
  }
  const leave = (event) => {
    cancelClose()
    if (!pinned.current && event.pointerType === 'mouse')
      timer.current = setTimeout(() => {
        if (!panel.current?.contains(document.activeElement)) hide()
      }, 180)
  }
  function show() {
    cancelClose()
    const menu = panel.current,
      anchor = row.current.getBoundingClientRect()
    menu.style.removeProperty('max-height')
    menu.showPopover()
    const gap = 4,
      edge = 8
    const width = menu.offsetWidth
    const fitsRight = anchor.right + gap + width <= window.innerWidth - edge
    const fitsLeft = anchor.left - gap - width >= edge
    let x = anchor.right + gap
    let y = anchor.top
    if (!fitsRight && fitsLeft) x = anchor.left - gap - width
    if (!fitsRight && !fitsLeft) {
      x = anchor.right - width
      const below = window.innerHeight - edge - anchor.bottom - gap
      const above = anchor.top - gap - edge
      const openBelow = below >= menu.offsetHeight || below >= above
      const available = openBelow ? below : above
      menu.style.maxHeight = Math.min(menu.offsetHeight, Math.max(0, available)) + 'px'
      y = openBelow ? anchor.bottom + gap : anchor.top - gap - menu.offsetHeight
    }
    menu.style.left = Math.max(edge, Math.min(x, window.innerWidth - width - edge)) + 'px'
    menu.style.top =
      Math.max(edge, Math.min(y, window.innerHeight - menu.offsetHeight - edge)) + 'px'
  }
  useEffect(() => {
    const menu = panel.current
    const sync = () => setOpen(menu.matches(':popover-open'))
    menu.addEventListener('toggle', sync)
    window.addEventListener('resize', hide)
    hide()
    return () => {
      cancelClose()
      menu.removeEventListener('toggle', sync)
      window.removeEventListener('resize', hide)
    }
  }, [route])
  useEffect(() => {
    if (!open) return
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (row.current?.contains(target) || panel.current?.contains(target)) return
      hide()
    }
    document.addEventListener('pointerdown', onOutside, true)
    return () => document.removeEventListener('pointerdown', onOutside, true)
  }, [open])
  useEffect(() => {
    if (!open) return
    const observer = new ResizeObserver(() => {
      if (panel.current?.matches(':popover-open')) show()
    })
    observer.observe(row.current)
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide()
    }
    document.addEventListener('keydown', escape)
    return () => {
      observer.disconnect()
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const toggleMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (pinned.current) return hide()
    pinned.current = true
    onExpand?.()
    show()
  }
  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      pinned.current = true
      onExpand?.()
      show()
      panel.current.querySelector('button')?.focus()
    }
  }
  return (
    <div
      ref={row}
      className="v2-more"
      data-active-more={active || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse' && !event.buttons) show()
      }}
      onPointerLeave={leave}
      onBlur={(event) => {
        if (event.relatedTarget && !row.current.contains(event.relatedTarget)) hide()
      }}
    >
      {entry ? (
        <>
          {entry}
          <Button variant="plain"
            className="v2-more-toggle"
            type="button"
            buttonRef={trigger}
            title="更多应用"
            aria-label="更多应用"
            aria-expanded={open}
            aria-controls="ab-more-apps"
            onClick={toggleMenu}
            onKeyDown={handleKeyDown}
          >
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            >
              <path d="m6 3.5 4.5 4.5L6 12.5" />
            </svg>
          </Button>
        </>
      ) : (
        <div className="v2-item">
          <Button variant="plain"
            type="button"
            buttonRef={trigger}
            data-tab="more"
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            aria-expanded={open}
            aria-controls="ab-more-apps"
            onClick={toggleMenu}
            onKeyDown={handleKeyDown}
          >
            <span className="v2-symbol" aria-hidden>
              {icon}
            </span>
            <span className="v2-label v2-nav-name"><span>{label}</span></span>
            {badge}
            <span
              className="v2-more-chevron"
              aria-hidden
              style={{ marginLeft: 'auto', opacity: 0.65 }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <path d="m6 3.5 4.5 4.5L6 12.5" />
              </svg>
            </span>
          </Button>
        </div>
      )}
      <div
        ref={panel}
        id="ab-more-apps"
        popover="manual"
        className="v2-more-menu"
        aria-label={label}
        onPointerEnter={cancelClose}
        onPointerLeave={leave}
        onClick={hide}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            hide()
            trigger.current?.focus()
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}
