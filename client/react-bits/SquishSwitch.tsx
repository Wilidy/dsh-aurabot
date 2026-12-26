import * as React from 'react'
import { Switch } from '../openaffectui/ui/Switch'
import { motionAllowed } from '../core/ui/interaction.ts'

const TAP_SLOP = { fine: 4, coarse: 8 }
const STRETCH_SPEED = 600
const MAX_STRETCH = .4
type Grip = {
  id: number; start: number; slop: number; origin: boolean; distance: number; scale: number
  moved: boolean; position: number; time: number; animate: boolean
}

export function SquishSwitch({ checked, label, title, onChange, disabled, className }: {
  checked: boolean
  label?: string
  title?: string
  disabled?: boolean
  onChange: (value: boolean) => void
  className?: string
}) {
  const grip = React.useRef<Grip | null>(null)
  const suppress = React.useRef(false)

  const down = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || grip.current || event.button !== 0 || !event.isPrimary) return
    suppress.current = false
    const node = event.currentTarget
    const rect = node.getBoundingClientRect()
    const distance = node.offsetWidth - node.offsetHeight
    if (distance <= 0 || !rect.width) return
    try { node.setPointerCapture(event.pointerId) } catch { return }
    grip.current = {
      id: event.pointerId, start: event.clientX, origin: checked, moved: false, distance,
      time: event.timeStamp, scale: node.offsetWidth / rect.width, position: checked ? distance : 0,
      slop: event.pointerType === 'touch' ? TAP_SLOP.coarse : TAP_SLOP.fine, animate: motionAllowed(node),
    }
  }
  const move = (event: React.PointerEvent<HTMLButtonElement>) => {
    const g = grip.current
    if (!g || g.id !== event.pointerId) return
    const dx = (event.clientX - g.start) * g.scale
    if (!g.moved && Math.abs(dx) <= g.slop) return
    g.moved = true
    const x = Math.max(0, Math.min(g.distance, dx + (g.origin ? g.distance : 0)))
    const speed = Math.abs(x - g.position) * 1000 / Math.max(1, event.timeStamp - g.time)
    const stretch = g.animate ? 1 + Math.min(MAX_STRETCH, speed / STRETCH_SPEED) * .6 : 1
    g.time = event.timeStamp
    g.position = x
    const node = event.currentTarget
    node.setAttribute('data-held', '')
    node.style.setProperty('--ab-grip-x', x + 'px')
    node.style.setProperty('--ab-grip-scale', stretch + ' ' + (1 / stretch))
  }
  const end = (event: React.PointerEvent<HTMLButtonElement>, cancel = false) => {
    const g = grip.current
    if (!g || g.id !== event.pointerId) return
    grip.current = null
    const node = event.currentTarget
    if (node.hasPointerCapture?.(event.pointerId)) node.releasePointerCapture(event.pointerId)
    node.removeAttribute('data-held')
    node.style.removeProperty('--ab-grip-x')
    node.style.removeProperty('--ab-grip-scale')
    suppress.current = g.moved || cancel
    if (cancel || disabled || !g.moved || checked !== g.origin) return
    if ((g.position > g.distance / 2) !== checked) onChange(!checked)
  }
  return <Switch trackOnly checked={checked} onChange={onChange} title={title} label={label}
    className={className} disabled={disabled} trackProps={{
      onPointerDown: down, onPointerMove: move, onPointerUp: event => end(event),
      onPointerCancel: event => end(event, true), onLostPointerCapture: event => end(event, true),
      onClickCapture: event => {
        if (suppress.current && event.detail !== 0) {
          event.preventDefault()
          event.stopPropagation()
        }
        suppress.current = false
      },
    }} />
}
