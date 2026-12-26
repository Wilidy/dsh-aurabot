import { motionAllowed } from '../core/ui/interaction.ts'

const DILATE = .19
const RUBBER = .55
const rubber = (over: number, dim: number) =>
  (over * dim * RUBBER) / (dim + RUBBER * Math.abs(over))

export function stretchSelection(node: HTMLElement, x: number, y: number, width: number, height: number) {
  const read = (key: string) => parseFloat(node.style.getPropertyValue('--segment-' + key))
  const dx = x + width / 2 - (read('x') + read('width') / 2)
  const horizontal = Math.abs(read('y') - y) < height / 2
  if (!horizontal || !Number.isFinite(dx) || Math.abs(dx) < 5 || !node.animate || !motionAllowed(node)) return
  const stretch = 1 + Math.abs(rubber(dx, width)) * DILATE / width
  try {
    const motion = node.animate([
      { scale: '1 1' },
      { scale: stretch + ' .96', offset: .32 },
      { scale: '.989 1.018', offset: .72 },
      { scale: '1 1' },
    ], { pseudoElement: '::before', duration: 365, easing: 'cubic-bezier(.23,1,.32,1)' })
    if (!(motion?.effect as KeyframeEffect)?.pseudoElement) motion?.cancel()
  } catch {  }
}
