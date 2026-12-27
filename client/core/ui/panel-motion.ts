import { releasePageSurfaces, retainPageSurfaces } from './page-surfaces.ts'
import { motionAllowed, playMotion } from './interaction.ts'
import { revealContent } from '../../react-bits/AnimatedContent.ts'

type Origin = { x: number; y: number; time: number }
const origins = new WeakMap<Element, Origin>()
const dialogOrigins = new WeakMap<Element, Origin>()

export function rememberTrigger(event: { target: EventTarget; currentTarget: Element }) {
  origins.delete(event.currentTarget)
  const node = (event.target as Element).closest?.('button,[role=button],a')
  if (!node) return
  const rect = node.getBoundingClientRect()
  origins.set(event.currentTarget, {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    time: performance.now(),
  })
}

export function placeRowLight(list: HTMLElement, row: HTMLElement | null, kind: string) {
  const mark = list.querySelector<HTMLElement>(':scope > .' + kind)
  if (!mark) return
  if (!row) {
    mark.style.opacity = '0'
    return
  }
  const rect = row.getBoundingClientRect()
  const area = list.getBoundingClientRect()
  const sx = area.width / list.offsetWidth || 1
  const sy = area.height / list.offsetHeight || 1
  const left = (rect.left - area.left) / sx - list.clientLeft
  const width = rect.width / sx
  const pad = row.closest('.canvas-entries') ? 8 : 0
  const start = Math.min(pad, Math.max(0, left))
  const end = Math.min(pad, Math.max(0, list.clientWidth - left - width))
  const x = left - start + list.scrollLeft
  const y = (rect.top - area.top) / sy - list.clientTop + list.scrollTop
  const transform = 'translate3d(' + x + 'px,' + y + 'px,0)'
  if (mark.style.transform && mark.style.transform !== transform) mark.dataset.travel = ''
  Object.assign(mark.style, {
    width: width + start + end + 'px', height: rect.height / sy + 'px', opacity: '1', transform,
  })
}
const hovered = new WeakMap<HTMLElement, HTMLElement>()
export function glideOverRow(event: { currentTarget: HTMLElement; target: EventTarget; pointerType: string; buttons: number }) {
  const list = event.currentTarget
  if (event.pointerType !== 'mouse' || event.buttons || !motionAllowed(list)) return
  const row = (event.target as Element).closest<HTMLElement>(
    '.v2-item,.v2-group-head,.ab-sel-opt:not([aria-disabled=true]),.ab-picker-list > button:enabled')
  if (!row || row.closest('.v2-more-menu') || hovered.get(list) === row) return
  hovered.set(list, row)
  placeRowLight(list, row, 'ab-hover-track')
}
function hideRow(event: { currentTarget: HTMLElement }) {
  hovered.delete(event.currentTarget)
  placeRowLight(event.currentTarget, null, 'ab-hover-track')
}
function followScroll(event: { currentTarget: HTMLElement }) {
  const list = event.currentTarget
  const row = list.querySelector<HTMLElement>('.v2-item:hover,.v2-group-head:hover,.ab-sel-opt:hover:not([aria-disabled=true]),.ab-picker-list > button:enabled:hover')
  if (row) hovered.set(list, row)
  else hovered.delete(list)
  placeRowLight(list, row, 'ab-hover-track')
}
export const hoverRowEvents = {
  onPointerOver: glideOverRow, onPointerMove: glideOverRow, onPointerUp: glideOverRow,
  onPointerLeave: hideRow, onScroll: followScroll, onKeyDownCapture: hideRow,
}

function recent(root: Element) {
  const origin = origins.get(root)
  return origin && performance.now() - origin.time < 700 ? origin : null
}

function originFrame(node: HTMLElement, origin: Origin) {
  const box = node.getBoundingClientRect()
  const x = origin.x - box.left - box.width / 2
  const y = origin.y - box.top - box.height / 2
  return { opacity: 0, transform: 'translate3d(' + x + 'px,' + y + 'px,0) scale(.16)' }
}

export function listenForDialogs(root: HTMLElement) {
  if (!root?.addEventListener) return
  const opening = (event: Event) => {
    const node = event.target as HTMLDialogElement
    if (!node.matches('dialog[data-oa-dialog]:not(.ab-layout-tour)')) return
    if ((event as ToggleEvent).newState !== 'open') return
    const origin = recent(root)
    dialogOrigins.delete(node)
    if (!origin || !motionAllowed(node) || !node.animate) return
    origins.delete(root)
    queueMicrotask(() => {
      if (!node.open || !node.isConnected) return
      dialogOrigins.set(node, origin)
      const surface = node.querySelector<HTMLElement>(':scope > .ui-dlg__panel') ?? node
      node.style.setProperty('--ab-modal-entry', 'none')
      const settle = surface.offsetWidth >= node.ownerDocument.documentElement.clientWidth - 4
        ? 'translateY(-4px)' : 'translateY(-3px) scale(1.012)'
      const animation = playMotion(surface, [
        { ...originFrame(surface, origin), easing: 'cubic-bezier(.2,.75,.2,1)' },
        { opacity: 1, transform: settle, offset: .72, easing: 'ease-out' },
        { opacity: 1, transform: 'none' },
      ], { duration: 495, easing: 'linear' })
      const release = () => node.style.removeProperty('--ab-modal-entry')
      node.addEventListener('close', release, { once: true })
      if (!animation) release()
    })
  }
  root.addEventListener('beforetoggle', opening, true)
  return () => root.removeEventListener('beforetoggle', opening, true)
}

export function dismissDialog(node: HTMLDialogElement, done: () => void) {
  if (!node?.animate || !motionAllowed(node)) return done()
  if (node.dataset.leaving) return
  node.dataset.leaving = 'true'
  const origin = dialogOrigins.get(node)
  const surface = node.querySelector<HTMLElement>(':scope > .ui-dlg__panel') ?? node
  const end = origin ? originFrame(surface, origin) : { opacity: 0, transform: 'translateY(12px) scale(.96)' }
  const exit = playMotion(surface, [end], { duration: 235, easing: 'cubic-bezier(.4,0,.45,1)', fill: 'forwards' })
  function finish() {
    delete node.dataset.leaving
    if (node.isConnected && node.open) done()
  }
  if (exit) void exit.finished.then(finish, finish)
  else finish()
}

const sweeps = new WeakMap<HTMLElement, () => void>()

export function revealPage(content: HTMLElement, switchingMode: boolean) {
  sweeps.get(content)?.()
  const panel = content.querySelector<HTMLElement>(':scope > .ab-view')
  if (!panel || !motionAllowed(panel)) {
    releasePageSurfaces(content)
    return
  }
  retainPageSurfaces(content)
  if (switchingMode) {
    const enter = revealContent(panel, { distance: 16, initialOpacity: .12, scale: .987, duration: 420 })
    releasePageSurfaces(content, enter)
    return () => enter?.cancel()
  }
  const mask = content.parentElement
  if (!mask?.classList.contains('ab-reveal-mask') || !content.animate ||
      !globalThis.CSS?.supports?.('mask-image', 'linear-gradient(black,transparent)')) {
    const enter = playMotion(panel, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 })
    releasePageSurfaces(content, enter)
    return () => enter?.cancel()
  }
  const timing = { duration: 525, easing: 'cubic-bezier(.22,.55,.28,1)' }
  mask.dataset.revealing = ''
  const sweep = mask.animate([
    { transform: 'translate3d(-60%,-60%,0)' }, { transform: 'none' },
  ], timing)
  const hold = content.animate([
    { transform: 'translate3d(150%,150%,0)' }, { transform: 'none' },
  ], timing)
  let active = true
  const clear = () => {
    if (!active) return
    active = false
    sweeps.delete(content)
    delete mask.dataset.revealing
    sweep.cancel()
    hold.cancel()
  }
  sweeps.set(content, clear)
  releasePageSurfaces(content, sweep)
  void sweep.finished.then(clear, clear)
  return clear
}
