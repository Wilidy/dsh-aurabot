const cards = '.ab-card, .window-card'
const loading = '.ab-load-skeleton, .ab-load-result[aria-busy=true], .ab-workspace[aria-busy=true], .ab-canvas-detail[aria-busy=true]'
const previousCoverage = new WeakMap<HTMLElement, number>()
const retained = new WeakMap<HTMLElement, () => void>()

function measure(content: HTMLElement) {
  const mask = content.parentElement
  const frame = mask?.parentElement
  if (!mask || !frame?.classList.contains('ab-reveal-window')) return
  const area = frame.getBoundingClientRect()
  if (!area.width || !area.height) return
  const visible = []
  const covered = new Set<Element>()
  let pixels = 0
  for (const card of content.querySelectorAll<HTMLElement>(cards)) {
    const parent = card.parentElement?.closest(cards)
    if (parent && covered.has(parent)) {
      covered.add(card)
      continue
    }
    const rect = card.getBoundingClientRect()
    const width = Math.min(rect.right, area.right) - Math.max(rect.left, area.left)
    const height = Math.min(rect.bottom, area.bottom) - Math.max(rect.top, area.top)
    if (width <= 0 || height <= 0) continue
    const { backgroundColor, borderRadius, visibility } = getComputedStyle(card)
    if (visibility === 'hidden' || backgroundColor === 'rgba(0, 0, 0, 0)') continue
    covered.add(card)
    pixels += width * height
    visible.push({ rect, backgroundColor, borderRadius })
  }
  return { mask, area, visible, coverage: Math.min(1, pixels / (area.width * area.height)) }
}

export function rememberPageCoverage(content: HTMLElement | null) {
  if (!content) return
  previousCoverage.set(content, measure(content)?.coverage ?? 0)
}

export function retainPageSurfaces(content: HTMLElement) {
  retained.get(content)?.()
  const previous = previousCoverage.get(content)
  previousCoverage.delete(content)
  if (!previous || content.querySelector(loading)) return
  const target = measure(content)
  if (!target?.coverage) return
  const { area, mask, visible, coverage } = target
  if (Math.min(previous, coverage) < Math.max(previous, coverage) * .65) return

  const layer = document.createElement('div')
  layer.className = 'ab-page-surfaces'
  layer.setAttribute('aria-hidden', 'true')
  for (const { rect, backgroundColor, borderRadius } of visible) {
    const surface = document.createElement('div')
    Object.assign(surface.style, {
      position: 'absolute', backgroundColor, borderRadius,
      top: (rect.top - area.top) + 'px', left: (rect.left - area.left) + 'px',
      width: rect.width + 'px', height: rect.height + 'px',
    })
    layer.append(surface)
  }
  mask.before(layer)
  const { scrollTop, scrollLeft } = content
  const onScroll = () => {
    if (scrollTop !== content.scrollTop || scrollLeft !== content.scrollLeft) remove()
  }
  const remove = () => {
    if (retained.get(content) !== remove) return
    content.removeEventListener('scroll', onScroll)
    retained.delete(content)
    layer.remove()
  }
  retained.set(content, remove)
  content.addEventListener('scroll', onScroll, { passive: true })
}

export function releasePageSurfaces(content: HTMLElement, animation?: Animation) {
  const remove = retained.get(content)
  if (!remove) return
  if (!animation) return remove()
  void animation.finished.then(remove, remove)
}
