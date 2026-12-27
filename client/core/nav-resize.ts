const minimum = 140

export function sidebarBounds(available: number, mobile = false) {
  if (mobile) {
    const max = Math.max(1, Math.min(360, Math.floor(available - 48)))
    return { min: Math.min(244, max), max }
  }
  const max = Math.max(1, Math.floor(available / 2))
  return { min: Math.min(minimum, max), max }
}

export function sidebarWidth(available: number, preferred: number | null, mobile = false) {
  const { min, max } = sidebarBounds(available, mobile)
  return Math.max(min, Math.min(max, Math.round(preferred ?? (mobile ? 280 : 221))))
}

export function attachSidebarResize(handle: HTMLElement, mobile: boolean) {
  const host = handle.parentElement
  if (!host) return
  const key = mobile ? 'aurabot.drawer-width' : 'aurabot.nav-width'
  let preferred: number | null = null
  try {
    const stored = Number(localStorage.getItem(key))
    if (Number.isFinite(stored) && stored >= minimum) preferred = stored
  } catch {}

  let available = 0
  let width = 0
  let dragging: { id: number; x: number; width: number } | null = null
  const apply = (value: number | null) => {
    width = sidebarWidth(available, value, mobile)
    host.style.setProperty('--ab-nav-width', width + 'px')
    handle.setAttribute('aria-valuenow', String(width))
    handle.setAttribute('aria-valuetext', width + ' 像素')
  }
  const measure = () => {
    if (mobile) {
      available = document.documentElement.clientWidth
    } else {
      const css = getComputedStyle(host)
      available =
        host.clientWidth -
        parseFloat(css.paddingLeft) -
        parseFloat(css.paddingRight) -
        parseFloat(css.columnGap)
    }
    if (!(available > 0)) return
    const { min, max } = sidebarBounds(available, mobile)
    handle.setAttribute('aria-valuemin', String(min))
    handle.setAttribute('aria-valuemax', String(max))
    apply(dragging ? width : preferred)
  }
  const save = (value: number | null) => {
    apply(value)
    preferred = value === null ? null : width
    try {
      if (preferred === null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(preferred))
    } catch {}
  }
  const begin = (event: PointerEvent) => {
    if (dragging || event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    dragging = { id: event.pointerId, x: event.clientX, width }
    host.setAttribute('data-nav-resizing', '')
  }
  const move = (event: PointerEvent) => {
    if (dragging?.id === event.pointerId) apply(dragging.width + event.clientX - dragging.x)
  }
  const finish = (commit: boolean) => {
    if (!dragging) return
    const start = dragging
    dragging = null
    if (commit && width !== start.width) save(width)
    else apply(preferred)
    host.removeAttribute('data-nav-resizing')
    if (handle.hasPointerCapture(start.id)) handle.releasePointerCapture(start.id)
  }
  const end = (event: PointerEvent) => {
    if (dragging?.id !== event.pointerId) return
    move(event)
    finish(true)
  }
  const cancel = (event: PointerEvent) => {
    if (dragging?.id === event.pointerId) finish(false)
  }
  const reset = () => save(null)
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && dragging) {
      event.preventDefault()
      event.stopPropagation()
      finish(false)
      return
    }
    if (dragging || event.ctrlKey || event.metaKey || event.altKey) return
    const step = event.shiftKey ? 32 : 8
    const { min, max } = sidebarBounds(available, mobile)
    switch (event.key) {
      case 'ArrowLeft':
        save(width - step)
        break
      case 'ArrowRight':
        save(width + step)
        break
      case 'Home':
        save(min)
        break
      case 'End':
        save(max)
        break
      case 'Enter':
        reset()
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  const events = new AbortController()
  const options = { signal: events.signal }
  handle.addEventListener('pointerdown', begin, options)
  handle.addEventListener('pointermove', move, options)
  handle.addEventListener('pointerup', end, options)
  handle.addEventListener('pointercancel', cancel, options)
  handle.addEventListener('lostpointercapture', cancel, options)
  handle.addEventListener('dblclick', reset, options)
  handle.addEventListener('keydown', keydown, options)
  window.addEventListener('blur', () => finish(false), options)
  const observer = new ResizeObserver(measure)
  observer.observe(mobile ? document.documentElement : host)
  measure()
  return () => {
    events.abort()
    observer.disconnect()
    finish(false)
    host.style.removeProperty('--ab-nav-width')
  }
}
