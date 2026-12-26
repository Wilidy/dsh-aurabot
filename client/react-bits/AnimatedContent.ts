import { playMotion } from '../core/ui/interaction.ts'

export function revealContent(node: HTMLElement | null, {
  distance = 16, initialOpacity = .5, duration = 365, scale = .995, reverse = false,
}: {
  distance?: number; initialOpacity?: number; duration?: number; scale?: number; reverse?: boolean
} = {}) {
  const offset = (reverse ? -1 : 1) * distance
  return playMotion(node, [
    { opacity: initialOpacity, transform: `translate3d(0,${offset}px,0) scale(${scale})` },
    { opacity: 1, transform: 'none' },
  ], { duration, easing: 'cubic-bezier(.2,.78,.25,1)' })
}
