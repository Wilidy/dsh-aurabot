const cards = '.ab-card, .window-card'
const loading = '.ab-load-skeleton, .ab-load-result[aria-busy=true], .ab-workspace[aria-busy=true], .ab-canvas-detail[aria-busy=true]'
const retained = new WeakMap<HTMLElement, { layer: HTMLElement, remove: () => void, release: () => void }>()

export function retainPageSurfaces(content: HTMLElement | null) {
  const mask = content?.parentElement
  const frame = mask?.parentElement
  if (!content || !mask || !frame?.classList.contains('ab-reveal-window')) return
  const area = frame.getBoundingClientRect()
  if (!area.width || !area.height) return
  const previous = retained.get(content)
  const layer = document.createElement('div')
  layer.className = 'ab-page-surfaces'
  layer.setAttribute('aria-hidden', 'true')
  const percent = (value: number, size: number) => (value * 100 / size) + '%'
  const covered = new Set<Element>()
  for (const card of content.querySelectorAll<HTMLElement>(cards)) {
    const parent = card.parentElement?.closest(cards)
    if (parent && covered.has(parent)) {
      covered.add(card)
      continue
    }
    const rect = card.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.bottom <= area.top || rect.top >= area.bottom ||
        rect.right <= area.left || rect.left >= area.right) continue
    const style = getComputedStyle(card)
    if (style.visibility === 'hidden' || style.backgroundColor === 'rgba(0, 0, 0, 0)') continue
    covered.add(card)
    const surface = document.createElement('div')
    Object.assign(surface.style, {
      position: 'absolute', backgroundColor: style.backgroundColor, borderRadius: style.borderRadius,
      top: percent(rect.top - area.top, area.height), left: percent(rect.left - area.left, area.width),
      width: percent(rect.width, area.width), height: percent(rect.height, area.height),
    })
    layer.append(surface)
  }
  if (!layer.childElementCount && previous) {
    layer.append(...Array.from(previous.layer.children))
  }
  previous?.remove()
  if (!layer.childElementCount) return
  mask.before(layer)
  let observer: MutationObserver | undefined
  const remove = () => {
    observer?.disconnect()
    layer.remove()
    if (retained.get(content)?.remove === remove) retained.delete(content)
  }
  const release = () => {
    if (content.querySelector(loading)) {
      if (!observer) {
        observer = new MutationObserver(release)
        observer.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
      }
      return
    }
    observer?.disconnect()
    const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'forwards' })
    void fade.finished.then(remove, remove)
  }
  retained.set(content, { layer, remove, release })
}

export function releasePageSurfaces(content: HTMLElement, animation?: Animation) {
  const entry = retained.get(content)
  if (!entry) return
  if (!animation) return entry.remove()
  void animation.finished.then(() => {
    if (retained.get(content) === entry) entry.release()
  }, entry.remove)
}
