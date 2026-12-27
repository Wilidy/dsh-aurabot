function hintFor(node: HTMLElement) {
  if (node.matches('[aria-expanded=true][aria-haspopup], .v2-more-toggle[aria-expanded=true]')) return
  if (node.querySelector('.ab-action-label')?.getClientRects().length) return
  if (node.dataset.hint != null) return node.dataset.hint
  // 只在指定的标签实际截断时显示全文，不把普通按钮内容作为说明。
  const label = node.matches('[data-overflow-label]') ? node :
    node.querySelector<HTMLElement>('.ui-button__label[data-text], [data-overflow-label]')
  if (label && label.clientWidth && label.scrollWidth > label.clientWidth + 1) return label.textContent
  if (node.matches('button[aria-label]') && /^[×✕‹›⋯]?$/.test(node.textContent.trim())) {
    return node.getAttribute('aria-label')
  }
}

export function listenForButtonHints(root: HTMLElement) {
  if (!root?.addEventListener) return
  const doc = root.ownerDocument
  const win = doc.defaultView
  const bubble = doc.createElement('div')
  bubble.className = 'ab-button-hint'
  bubble.popover = 'manual'
  // 控件本身已提供无障碍名称和补充说明，避免重复朗读。
  bubble.setAttribute('aria-hidden', 'true')
  const events = new AbortController()
  const options = { capture: true, signal: events.signal }
  let current: HTMLElement | null = null
  let timer: number
  const observer = new ResizeObserver(() => {
    if (!current) return
    if (!root.contains(current) || !current.getClientRects().length || hintFor(current) !== bubble.textContent) hide()
  })
  const hide = () => {
    if (!current) return
    observer.disconnect()
    win.clearTimeout(timer)
    current = null
    bubble.remove()
  }
  const enter = (event: PointerEvent | FocusEvent) => {
    if ('pointerType' in event && (event.pointerType === 'touch' || event.buttons)) return
    const target = event.target as Element
    if (event.type === 'focusin' && !target.matches(':focus-visible')) return
    const node = target.closest<HTMLElement>('[data-hint],button')
    if (current === node) return
    hide()
    if (!node) return
    current = node
    timer = win.setTimeout(() => {
      const text = hintFor(node)
      if (!text || !root.contains(node) || !node.getClientRects().length) return hide()
      bubble.textContent = text
      root.append(bubble)
      bubble.showPopover()
      observer.observe(node)
      const rect = node.getBoundingClientRect()
      const gap = 8
      const left = rect.left + (rect.width - bubble.offsetWidth) / 2
      const right = doc.documentElement.clientWidth - bubble.offsetWidth - gap
      const below = rect.bottom + gap
      const bottom = win.innerHeight - bubble.offsetHeight - gap
      const top = below <= bottom ? below : rect.top - bubble.offsetHeight - gap
      bubble.style.left = Math.max(gap, Math.min(left, right)) + 'px'
      bubble.style.top = Math.max(gap, Math.min(top, bottom)) + 'px'
    }, event.type === 'focusin' ? 0 : 180)
  }
  const leave = (event: PointerEvent | FocusEvent) => {
    if (current?.contains(event.target as Node) && !current.contains(event.relatedTarget as Node)) hide()
  }
  root.addEventListener('pointerover', enter, options)
  root.addEventListener('pointerout', leave, options)
  root.addEventListener('focusin', enter, options)
  root.addEventListener('focusout', leave, options)
  doc.addEventListener('keydown', event => { if (event.key === 'Escape') hide() }, options)
  for (const type of ['pointerdown', 'pointercancel', 'click', 'close']) root.addEventListener(type, hide, options)
  win.addEventListener('scroll', hide, options)
  for (const type of ['resize', 'popstate', 'hashchange', 'blur']) win.addEventListener(type, hide, { signal: events.signal })
  return () => {
    events.abort()
    hide()
  }
}
