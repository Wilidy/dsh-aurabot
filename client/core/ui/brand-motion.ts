type Point = { x: number; y: number }
const samples = 96
const tau = Math.PI * 2
const coords = (x: number, y: number) => x.toFixed(2) + ' ' + y.toFixed(2)

export const rays = Array.from({ length: 8 }, (_, i) => {
  const angle = (i * 45 - 98) * Math.PI / 180
  const x = Math.cos(angle), y = Math.sin(angle)
  const at = (r: number, w: number) => coords(r * x - w * y + 12, r * y + w * x + 12)
  const tip = i % 2 ? 9.6 : 10.75
  const arc = 'A1.13 1.13 0 0 1 '
  return (i ? 'L' : 'M') + at(1.58 / Math.tan(Math.PI / 8), -1.58) +
    'L' + at(tip - 1.13, -1.58) + arc + at(tip, -.45) +
    'L' + at(tip, .45) + arc + at(tip - 1.13, 1.58)
}).join('') + 'Z'

function outline(svg: SVGSVGElement) {
  const path = Array.from(svg.querySelectorAll('path')).find(node =>
    /^M[^Mm]+Z$/i.test(node.getAttribute('d')?.trim() || ''))
  if (!path || svg.viewBox.baseVal.width !== 24) return
  const length = path.getTotalLength()
  if (!length || !Number.isFinite(length)) return
  const transforms = path.transform.baseVal
  let matrix = svg.createSVGMatrix()
  for (let i = 0; i < transforms.numberOfItems; i++) matrix = matrix.multiply(transforms.getItem(i).matrix)
  const points = Array.from({ length: samples }, (_, i) => {
    const point = path.getPointAtLength(length * i / samples)
    return point.matrixTransform(matrix)
  })
  const area = points.reduce((sum, a, i) => {
    const b = points[(i + 1) % samples]
    return sum + a.x * b.y - a.y * b.x
  }, 0)
  if (area < 0) points.reverse()
  const start = points.reduce((best, p, i) =>
    Math.atan2(Math.abs(p.x - 12), 12 - p.y) <
    Math.atan2(Math.abs(points[best].x - 12), 12 - points[best].y) ? i : best, 0)
  const stroke = svg.getAttribute('stroke')
  const color = stroke || svg.querySelector('stop[offset=".4"]')?.getAttribute('stop-color') ||
    path.getAttribute('fill') || svg.getAttribute('fill') || 'currentColor'
  return {
    points: points.slice(start).concat(points.slice(0, start)),
    color,
    fillOpacity: Number(svg.getAttribute('fill-opacity') ?? (stroke ? 0 : 1)),
    width: stroke ? Number(svg.getAttribute('stroke-width')) * Math.hypot(matrix.a, matrix.b) : 0,
  }
}

export function twistFrame(from: Point[], to: Point[], t: number) {
  const bend = Math.sin(t * Math.PI)
  const d = from.map((a, i) => {
    const b = to[(i + samples / 4) % samples]
    const u = tau * i / samples
    const angle = t * Math.PI / 2 + bend * .35 * Math.sin(2 * u - t * Math.PI)
    const cos = Math.cos(angle), sin = Math.sin(angle)
    const scale = 1 - bend * (.14 + .08 * Math.sin(3 * u))
    const x = (a.x - 12) * (1 - t) + (b.y - 12) * t
    const y = (a.y - 12) * (1 - t) - (b.x - 12) * t
    return coords(12 + scale * (x * cos - y * sin), 12 + scale * (x * sin + y * cos))
  })
  return 'path("M' + d.join('L') + 'Z")'
}

function freeze(line: SVGPathElement, view: Window) {
  const style = view.getComputedStyle(line)
  const d = style.d?.match(/^path\("(.+)"\)$/)?.[1]
  if (!d || !line.ownerSVGElement) return
  const svg = line.ownerSVGElement.cloneNode(false) as SVGSVGElement
  svg.setAttribute('stroke', style.stroke)
  svg.setAttribute('stroke-width', String(parseFloat(style.strokeWidth)))
  svg.setAttribute('fill', style.fill)
  svg.setAttribute('fill-opacity', style.fillOpacity)
  const path = line.cloneNode(false) as SVGPathElement
  path.setAttribute('d', d)
  svg.appendChild(path)
  return svg
}

export function animateBrand(old: SVGSVGElement, next: SVGSVGElement) {
  const host = next.parentElement
  const view = next.ownerDocument.defaultView
  if (!host || !next.animate || !view || view.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !host.getClientRects().length) return
  host.insertBefore(old, next)
  const animations: Animation[] = []
  const changed = old.querySelector('path')?.getAttribute('d') !== next.querySelector('path')?.getAttribute('d')
  const canTwist = changed && view.CSS.supports('d', 'path("M0 0L1 1Z")')
  const from = canTwist && outline(old)
  const to = canTwist && outline(next)
  const line = next.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path')
  const timing = { duration: from && to ? 460 : 230, easing: 'cubic-bezier(.37,0,.42,1)', fill: 'both' as const }
  const clean = () => {
    for (const animation of animations) animation.cancel()
    old.remove()
    line.parentElement?.remove()
  }
  if (from && to) {
    const layer = next.cloneNode(false) as SVGSVGElement
    layer.removeAttribute('stroke')
    layer.setAttribute('stroke-linejoin', 'round')
    layer.appendChild(line)
    host.insertBefore(layer, next)
    const frames = Array.from({ length: 11 }, (_, i) => ({
      d: twistFrame(from.points, to.points, i / 10), offset: .13 + i * .074,
    }))
    frames.unshift({ ...frames[0], offset: 0 })
    frames.push({ ...frames[frames.length - 1], offset: 1 })
    animations.push(line.animate(frames, timing), line.animate([
      { stroke: from.color, fill: from.color, strokeWidth: from.width, fillOpacity: from.fillOpacity, opacity: 0 },
      { opacity: 1, offset: .09 },
      { strokeWidth: 1.7, fillOpacity: .04, offset: .5 },
      { opacity: 1, offset: .91 },
      { stroke: to.color, fill: to.color, strokeWidth: to.width, fillOpacity: to.width ? 0 : 1, opacity: 0 },
    ], timing))
  }
  const swap = from && to ? .13 : 1
  animations.push(
    old.animate([{ opacity: 1 }, { opacity: 0, offset: swap }, { opacity: 0 }], timing),
    next.animate([{ opacity: 0 }, { opacity: 0, offset: 1 - swap }, { opacity: 1 }], timing),
  )
  animations[0].onfinish = clean
  return () => {
    const progress = animations[0].effect?.getComputedTiming().progress
    let current: SVGSVGElement | undefined
    if (progress != null && host.isConnected) {
      if (progress < swap / 2) current = old
      else if (progress < 1 - swap / 2 && line.isConnected) current = freeze(line, view)
    }
    clean()
    return current
  }
}
