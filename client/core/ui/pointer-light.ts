export function trackPointerLight(light: HTMLElement) {
  const layer = light.parentElement
  const root = layer?.parentElement
  const view = light.ownerDocument.defaultView
  if (!view || !root || !layer) return
  let bounds: DOMRect | undefined
  let frame = 0
  let x = 0
  let y = 0
  let target: Element | undefined
  let overCard = false
  function hide() {
    if (frame) view.cancelAnimationFrame(frame)
    frame = 0
    bounds = undefined
    target = undefined
    light.style.opacity = '0'
  }
  function paint() {
    frame = 0
    bounds ??= layer.getBoundingClientRect()
    const next = !!target?.closest?.('.surface,.ab-card,.ui-cf__card,.ab-plot,.ps-card')
    if (overCard !== next) {
      light.toggleAttribute('data-card', next)
      overCard = next
    }
    target = undefined
    light.style.transform = `translate3d(${Math.round(x - bounds.left)}px,${Math.round(y - bounds.top)}px,0)`
    if (light.style.opacity !== '1') light.style.opacity = '1'
  }
  function move(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons) return
    x = event.clientX
    y = event.clientY
    target = event.target as Element
    if (!frame) frame = view.requestAnimationFrame(paint)
  }
  function press(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.button !== 0) hide()
  }
  function scroll(event: Event) {
    if (event.target === view || !root.contains(event.target as Node)) hide()
  }
  root.addEventListener('pointermove', move, { passive: true })
  root.addEventListener('pointerleave', hide)
  root.addEventListener('pointerdown', press, true)
  root.addEventListener('pointerup', move, true)
  root.addEventListener('pointercancel', hide)
  view.addEventListener('resize', hide)
  view.addEventListener('blur', hide)
  view.addEventListener('scroll', scroll, true)
  const observer = new ResizeObserver(hide)
  observer.observe(layer)
  return () => {
    hide()
    observer.disconnect()
    root.removeEventListener('pointermove', move)
    root.removeEventListener('pointerleave', hide)
    root.removeEventListener('pointerdown', press, true)
    root.removeEventListener('pointerup', move, true)
    root.removeEventListener('pointercancel', hide)
    view.removeEventListener('resize', hide)
    view.removeEventListener('blur', hide)
    view.removeEventListener('scroll', scroll, true)
  }
}
