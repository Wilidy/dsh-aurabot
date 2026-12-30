// Only excess motion at a real boundary is elastic. The browser still owns
// scrolling, inertia, text selection, keyboard navigation and the scroll range.
export function edgePull(scroller: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>, dy: number) {
  const end = scroller.scrollHeight - scroller.clientHeight
  if (end < 2) return 0
  return (dy > 0 ? scroller.scrollTop <= 1 : end - scroller.scrollTop <= 1) ? dy : 0
}

export function rubberBand(distance: number, height: number) {
  const limit = Math.min(72, height * .085)
  const pull = Math.abs(distance) * .48
  return limit > 0 ? Math.sign(distance) * limit * pull / (limit + pull) : 0
}

const controls = 'input,textarea,select,[contenteditable=true],[role=slider],[role=listbox],dialog,[role=dialog],.ui-cf__viewport'
const dragHandles = 'button,a,label,summary,[draggable=true],[role=button],[role=tab],video,audio,canvas'

function ownsGesture(root: HTMLElement, target: EventTarget | null, drag: boolean) {
  if (!(target instanceof Element) || target.closest(controls) || (drag && target.closest(dragHandles))) return true
  // A mouse drag starting on text must remain a normal text selection.
  if (drag && Array.from(target.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim())) return true
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) return true
  }
  return false
}

type Drag = { x: number; y: number; pointer?: number; started: boolean }

export function listenForScrollEdges(root: HTMLElement | null) {
  const surface = root?.parentElement
  if (!root || !surface?.classList?.contains('ab-reveal-mask')) return
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const events = new AbortController()
  const options = { signal: events.signal, passive: true }
  let drag: Drag | undefined
  let raw = 0, offset = 0, velocity = 0, height = 0
  let wheelUntil = 0, frame = 0, last = 0

  function reset() {
    if (frame) cancelAnimationFrame(frame)
    frame = last = raw = offset = velocity = wheelUntil = 0
    drag = undefined
    surface.style.translate = surface.style.scale = ''
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw)
  }

  function draw(now: number) {
    frame = 0
    if (drag?.started) {
      offset = rubberBand(raw, height)
      velocity = last = 0
    } else {
      if (now >= wheelUntil) raw = 0
      const target = rubberBand(raw, height)
      // Integrate in small time steps so 60 Hz and high refresh screens settle alike.
      const elapsed = last ? Math.min(48, now - last) : 16
      last = now
      const steps = Math.max(1, Math.ceil(elapsed / 6))
      const dt = elapsed / (steps * 1000)
      for (let i = 0; i < steps; i++) {
        velocity += ((target - offset) * 440 - velocity * 31) * dt
        offset += velocity * dt
      }
      if (!raw && Math.abs(offset) < .08 && Math.abs(velocity) < 1) return reset()
      schedule()
    }
    // Individual transforms compose with the page reveal. The scroller's
    // layout, floating save bar and sidebar never change dimensions.
    surface.style.translate = '0 ' + offset.toFixed(2) + 'px'
    surface.style.scale = '1 ' + (1 + Math.min(.014, Math.abs(offset) * .22 / height)).toFixed(5)
  }

  function release() {
    drag = undefined
    wheelUntil = raw = 0
    if (offset) schedule()
  }

  function pull(dy: number) {
    if (raw * dy < 0) raw = 0
    height = root.clientHeight
    raw = Math.max(-height, Math.min(height, raw + dy))
    schedule()
  }

  root.addEventListener('wheel', event => {
    if (reduce?.matches || drag || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
    const dy = edgePull(root, -event.deltaY)
    if (!dy) return release()
    if (ownsGesture(root, event.target, false)) return
    wheelUntil = performance.now() + 90
    pull(dy * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1))
  }, options)

  function start(event: Event, point: Touch | PointerEvent, pointer?: number) {
    if (raw || offset) release()
    if (reduce?.matches || event.defaultPrevented) return
    if (pointer !== undefined) {
      if (!edgePull(root, 1) && !edgePull(root, -1)) return
      if (event.target === root && point.clientX >= root.getBoundingClientRect().left + root.clientWidth) return
    }
    if (ownsGesture(root, event.target, pointer !== undefined)) return
    drag = { x: point.clientX, y: point.clientY, pointer, started: false }
  }

  function move(point: Touch | PointerEvent) {
    if (!drag) return
    const dy = point.clientY - drag.y
    if (!drag.started) {
      if (Math.abs(point.clientX - drag.x) > Math.max(5, Math.abs(dy)) || window.getSelection()?.isCollapsed === false)
        return release()
      if (Math.abs(dy) < 3) return
      if (!edgePull(root, dy)) {
        drag.x = point.clientX
        drag.y = point.clientY
        return
      }
      drag.started = true
      raw = 0
    }
    drag.y = point.clientY
    if (raw && raw * (raw + dy) <= 0) return release()
    pull(dy)
  }

  root.addEventListener('touchstart', event => {
    if (event.touches.length === 1) start(event, event.touches[0])
    else release()
  }, options)
  root.addEventListener('touchmove', event => {
    if (drag && drag.pointer === undefined && event.touches.length === 1) move(event.touches[0])
  }, options)
  root.addEventListener('touchend', release, options)
  root.addEventListener('touchcancel', release, options)
  root.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0 && !event.shiftKey)
      start(event, event, event.pointerId)
  }, options)
  root.addEventListener('selectstart', event => {
    if (drag?.pointer !== undefined) event.preventDefault()
  }, { signal: events.signal })
  window.addEventListener('pointermove', event => {
    if (drag?.pointer === event.pointerId) move(event)
  }, options)
  function end(event: PointerEvent) {
    if (drag?.pointer === event.pointerId) release()
  }
  window.addEventListener('pointerup', end, options)
  window.addEventListener('pointercancel', end, options)
  root.addEventListener('scroll', () => {
    if (raw && !edgePull(root, raw)) release()
  }, options)
  window.addEventListener('blur', reset, options)
  window.addEventListener('resize', reset, options)
  document.addEventListener('visibilitychange', reset, options)
  reduce?.addEventListener?.('change', reset, options)
  return () => {
    events.abort()
    reset()
  }
}
