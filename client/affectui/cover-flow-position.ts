// Positions stay continuous across a seam. Only lookups, labels and callbacks use real indices.
export const COVER_RADIUS = 7

export function cardIndex(slot: number, count: number) {
  return count > 0 ? ((slot % count) + count) % count : 0
}

export function nearestCard(index: number, position: number, count: number) {
  if (count < 2) return 0
  const cycle = Math.floor(position / count) * count
  const delta = cycle + index - position
  return cycle + index + (Math.abs(delta) > count / 2 ? -Math.sign(delta) * count : 0)
}

// At most one extra position on each side. Its opacity reaches zero before it is recycled.
export function coverSlots(center: number, count: number, loop: boolean) {
  if (!count) return []
  const radius = loop ? Math.min(COVER_RADIUS, Math.floor(count / 2)) + 1 : COVER_RADIUS
  const first = loop ? center - radius : Math.max(0, center - radius)
  const last = loop ? center + radius : Math.min(count - 1, center + radius)
  return Array.from({ length: last - first + 1 }, (_, k) => first + k)
}

export function coverOpacity(distance: number, count: number) {
  // Two cards need a neighbour in each direction. A longer deck has no duplicate in the centre.
  const end = Math.min(COVER_RADIUS + 1, Math.max(2, (count + 1) / 2))
  const a = Math.min(1, Math.max(0, end - distance))
  return a * a * (3 - 2 * a)
}

export function wheelCards(delta: number, deltaMode: number, pixelsPerCard: number) {
  const steps = deltaMode === 2 ? Math.sign(delta) : delta / (deltaMode === 1 ? 3 : pixelsPerCard)
  return Math.max(-3, Math.min(3, steps))
}

// Discrete steps ease in as well as out. Carry forward an in-flight velocity only if it still
// points at the new destination. The limited tangent keeps the curve monotone.
export function cardStep(from: number, to: number, velocity: number) {
  const distance = to - from
  if (Math.abs(distance) < 0.0006) return null
  const duration = Math.min(.58, .44 * Math.sqrt(Math.abs(distance)) + .14 * Math.max(0, 1 - Math.abs(distance)))
  const slope = Math.min(2.5, Math.max(0, velocity * duration / distance))
  return { from, distance, duration, slope, elapsed: 0 }
}

export function sampleCardStep(step: NonNullable<ReturnType<typeof cardStep>>, elapsed: number) {
  const t = Math.min(1, Math.max(0, elapsed / step.duration))
  const rest = 1 - t
  const blend = t * t * (3 - 2 * t) + step.slope * t * rest * rest
  const speed = rest * (6 * t + step.slope * (1 - 3 * t))
  return {
    pos: step.from + step.distance * blend,
    vel: step.distance * speed / step.duration,
    done: t === 1,
  }
}
