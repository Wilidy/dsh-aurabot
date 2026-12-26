function offsetTop(node: HTMLElement) {
  let top = 0
  for (let p = node; p; p = p.offsetParent as HTMLElement | null) top += p.offsetTop
  return top
}

export function aboutViewport(height: number, firstOffset: number) {
  const offset = Math.min(Math.max(0, firstOffset), height)
  return { offset, first: Math.max(0, height - offset), next: height }
}

export function fitAboutScreens(first: HTMLElement) {
  const scroll = first?.closest<HTMLElement>('.ab-content')
  if (!scroll) return
  let previous = ''
  function measure() {
    const size = aboutViewport(scroll.clientHeight, offsetTop(first) - offsetTop(scroll))
    if (size.next <= 0) return
    const signature = size.offset + ':' + size.next
    if (previous === signature) return
    previous = signature
    scroll.style.setProperty('--about-offset', size.offset + 'px')
    scroll.style.setProperty('--about-first', size.first + 'px')
    scroll.style.setProperty('--about-next', size.next + 'px')
  }
  measure()
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
  observer?.observe(scroll)
  const header = scroll.querySelector(':scope > .ab-topbar')
  if (header) observer?.observe(header)
  return () => {
    observer?.disconnect()
    for (const name of ['--about-offset', '--about-first', '--about-next']) scroll.style.removeProperty(name)
  }
}
