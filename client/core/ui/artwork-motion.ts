export function backgroundClick(event: MouseEvent) {
  const el = event.target
  if (!(el instanceof HTMLElement) || !event.detail || event.button !== 0 || event.defaultPrevented) return false
  if (el.ownerDocument.getSelection()?.isCollapsed === false) return false
  if (!el.matches('main,section,article,div,header,footer') || el.isContentEditable) return false
  if (el.closest('a,button,label,input,textarea,select,summary,dialog,nav,aside,[role]:not([role="main"]):not([role="region"]),[tabindex]:not([tabindex="-1"]),[draggable=true],.ab-row,.font-setting,.ab-switch-row,.ab-picker-list,.ab-plot,.ab-activity,.companion-room,.v2-nav')) return false
  if (Array.from(el.childNodes).some(node => node.nodeType === 3 && node.textContent?.trim())) return false
  return ['default', 'auto'].includes(getComputedStyle(el).cursor)
}

export function artworkClicks(random = Math.random) {
  const threshold = () => 2 + Math.floor(random() * 9)
  let count = 0, goal = threshold(), last = 0, until = 0
  return (now: number, blank: boolean) => {
    if (!blank || now - last > 1800) count = 0
    if (!blank || now < until) return false
    last = now
    if (++count < goal) return false
    count = 0
    goal = threshold()
    until = now + 18000
    return true
  }
}

export function artworkIdle(doc: Document, play: () => void, random = Math.random) {
  let timer: ReturnType<typeof setTimeout>
  const schedule = () => {
    clearTimeout(timer)
    if (!doc.hidden) timer = setTimeout(() => {
      if (!doc.hidden) play()
      schedule()
    }, 35000 + Math.floor(random() * 55000))
  }
  doc.addEventListener('visibilitychange', schedule)
  schedule()
  return {
    schedule,
    dispose() {
      clearTimeout(timer)
      doc.removeEventListener('visibilitychange', schedule)
    },
  }
}

export function artworkFrames(accent: string, angle: number) {
  const spin = accent === 'mono' || accent === 'coffee'
  const end = angle + (accent === 'mono' ? 60 : 30)
  const transforms = accent === 'ink'
    ? ['none', 'translateX(-18%)', 'none']
    : spin ? ['rotate(' + angle + 'deg)', 'rotate(' + end + 'deg)']
    : ['none', 'skewX(-3deg) rotate(3deg)', 'skewX(2deg) rotate(-2deg)', 'rotate(1deg)', 'none']
  return { transforms, duration: spin ? 5800 : 4800, angle: spin ? end % 360 : 0 }
}
