import React from './react.ts'
import { artworkClicks, artworkFrames, backgroundClick } from './artwork-motion.ts'

type Motif = { dark: boolean; id: string }

function useArtworkMotion(accent: string, dark: boolean) {
  const ref = React.useRef(null)
  React.useEffect(() => {
    const box: HTMLElement = ref.current
    if (!box?.querySelector || typeof ResizeObserver === 'undefined') return
    const glow = box.querySelector<HTMLElement>('.ab-edge-glow')
    const root = box.closest<HTMLElement>('.ab-root')
    if (!glow?.animate || !root || !box.animate) return
    const paths = Array.from(box.querySelectorAll<SVGPathElement>('[data-flight]'))
    const samples = new Map<SVGPathElement, Keyframe[]>()
    let flight: Animation | undefined
    let motion: Animation | undefined
    let timer: ReturnType<typeof setTimeout>
    let index = 0
    let reverse = Math.random() < .5
    let frame = 0, x = 0, y = 0
    const dodge = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || glow.hasAttribute('data-dodging') || flight?.playState !== 'running') return
      x = event.clientX
      y = event.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (flight?.playState !== 'running') return
        const rect = glow.getBoundingClientRect()
        if (Math.hypot(x - rect.left - rect.width / 2, y - rect.top - rect.height / 2) <= 76)
          glow.setAttribute('data-dodging', '')
      })
    }
    function launch() {
      const cycle = accent === 'coffee' ? 2 : 1
      const offset = accent === 'coffee' ? angle / 30 : accent === 'mono' ? angle / 60 : 0
      const path = paths[(index % cycle + paths.length - offset) % paths.length]
      if (!path || !box.clientWidth || !glow || document.hidden) return
      let frames = samples.get(path)
      if (!frames) {
        const matrix = path.getCTM()
        if (!matrix) return
        const length = path.getTotalLength()
        frames = Array.from({ length: 101 }, (_, i) => {
          const t = i / 100
          const point = path.getPointAtLength(length * t).matrixTransform(matrix)
          return {
            transform: 'translate3d(' + point.x + 'px,' + point.y + 'px,0)',
            opacity: Math.min(.32, t * 2.4, (1 - t) * 2.4),
          }
        })
        samples.set(path, frames)
      }
      glow.removeAttribute('data-dodging')
      glow.style.color = path.getAttribute('color')!
      const duration = Number(path.dataset.flight) * 1000
      flight = glow.animate(frames, { duration, direction: reverse ? 'reverse' : 'normal' })
      if (++index % cycle === 0) reverse = !reverse
      timer = setTimeout(launch, duration + 22000 + Math.random() * 18000)
    }
    const finishDodge = () => {
      if (glow.hasAttribute('data-dodging')) flight?.cancel()
    }
    glow.addEventListener('transitionend', finishDodge)
    const tapped = artworkClicks()
    const rotor = box.querySelector<SVGGElement>('.ab-knot-turn') ?? box
    let angle = 0
    const react = (event: MouseEvent) => {
      if (document.hidden || !tapped(performance.now(), backgroundClick(event))) return
      const next = artworkFrames(accent, angle)
      angle = next.angle
      motion?.cancel()
      motion = rotor.animate(next.transforms.map(transform => ({
        transform, easing: 'cubic-bezier(.4,0,.25,1)',
      })), { duration: next.duration, fill: 'forwards' })
      if (accent === 'mono' || accent === 'coffee') {
        flight?.cancel()
        clearTimeout(timer)
        timer = setTimeout(launch, next.duration + 12000)
      }
      motion.onfinish = () => {
        if (accent === 'mono') angle = 0
        rotor.style.transform = angle ? 'rotate(' + angle + 'deg)' : ''
        motion?.cancel()
      }
    }
    const reset = () => {
      flight?.cancel()
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(launch, 4000)
    }
    const observer = new ResizeObserver(() => { samples.clear(); reset() })
    observer.observe(box)
    root.addEventListener('pointermove', dodge, { passive: true, capture: true })
    root.addEventListener('click', react, true)
    document.addEventListener('visibilitychange', reset)
    return () => {
      observer.disconnect()
      glow.removeEventListener('transitionend', finishDodge)
      document.removeEventListener('visibilitychange', reset)
      root.removeEventListener('click', react, true)
      root.removeEventListener('pointermove', dodge, true)
      if (frame) cancelAnimationFrame(frame)
      rotor.style.transform = ''
      clearTimeout(timer)
      flight?.cancel()
      motion?.cancel()
    }
  }, [accent, dark])
  return ref
}

function Whale({ dark, id }: Motif) {
  const fin = dark
    ? 'M1052 1080 Q1081 1021 1090 988 C976 909 943 803 1000 720 Q1025 685 1039 718 C1077 832 1153 778 1184 888 C1280 789 1332 872 1404 782 C1467 714 1453 892 1365 950 C1279 1015 1211 996 1190 1015 Q1177 1025 1170 1082Z'
    : 'M1034 1080 Q1062 1034 1074 990 C964 917 905 812 979 710 Q1006 666 1026 720 C1063 822 1150 770 1177 885 C1262 788 1333 865 1412 764 C1463 705 1477 864 1371 947 C1286 1019 1207 998 1186 1020 Q1171 1032 1163 1082Z'
  return (
    <>
      <defs>
        <linearGradient id={id} x2=".4" y2="1">
          <stop stopColor={dark ? '#191f29' : '#f3f6fc'} />
          <stop offset="1" stopColor={dark ? '#151b25' : '#f9fafe'} />
        </linearGradient>
        <linearGradient id={id + 'edge'} x2=".2" y2="1">
          <stop stopColor={dark ? '#88baff' : 'white'} />
          <stop offset=".33" stopColor={dark ? '#4268a2' : 'white'} stopOpacity={dark ? 0 : 1} />
          <stop offset="1" stopColor={dark ? '#182233' : '#c1d4f3'} stopOpacity=".3" />
        </linearGradient>
      </defs>
      <path className="ab-fin" d={fin} fill={'url(#' + id + ')'} stroke={'url(#' + id + 'edge)'} strokeWidth={dark ? 1.6 : 3} />
      <path d={fin} data-flight="15" visibility="hidden" color={dark ? "#88caff" : "#497fde"} />
      {dark && <path d="M1052 1080 Q1081 1021 1090 988" stroke="#5674a0" opacity=".7" strokeWidth="1.5" fill="none" />}
      {dark && <path d="M1184 888 C1280 789 1332 872 1404 782 Q1424 758 1436 767"
        stroke="#779ed4" opacity=".82" strokeWidth="1.4" fill="none" />}
    </>
  )
}

const ribbon = [
  'M-38 4 V-51.96 A8 8 0 0 1 -34 -58.89 L20 -90.07',
  'A52.57 52.57 0 0 1 94.3 -23.35 L80.3 -31.43',
  'A36.57 36.57 0 0 0 28 -76.21 L-22 -47.34 V13.2 Z',
].join(' ')

function Ribbons({ dark, id }: Motif) {
  return (
    <>
      <defs>
        <linearGradient id={id} x1=".35" y1="1" x2=".5" y2="0">
          <stop stopColor={dark ? '#101013' : '#dedee5'} />
          <stop offset=".18" stopColor={dark ? '#1e1e21' : '#f8f8fa'} />
          <stop offset=".45" stopColor={dark ? '#28282b' : '#ededf1'} />
          <stop offset="1" stopColor={dark ? '#1d1d20' : '#ffffff'} />
        </linearGradient>
      </defs>
      <svg x="1138" y="733" width="624" height="624" viewBox="0 0 200 200" overflow="visible">
        <g className="ab-knot-turn">
          <g className="ab-ribbons" transform="translate(100 100)" fill={'url(#' + id + ')'}>
            {[0, 60, 120, 180, 240, 300].map(angle => (
              <path key={angle} transform={'rotate(' + angle + ')'} d={ribbon} />
            ))}
          </g>
        </g>
      </svg>
      <g transform="translate(1450 1045) scale(3.12)">
        {[0, 60, 120, 180, 240, 300].map(angle => <path key={angle} transform={'rotate(' + angle + ')'} visibility="hidden" data-flight="9" color={dark ? '#efefff' : '#737389'}
          d="M-94.3 23.35 A52.57 52.57 0 0 1 -67.37 -69.99 A52.57 52.57 0 0 1 26.93 -93.34" />)}
      </g>
    </>
  )
}

function Gemini({ dark, id }: Motif) {
  const edge = 'M0 640 C0 318 318 0 640 0 C318 0 0 -318 0 -640'
  const star = edge + ' C0 -318 -318 0 -640 0 C-318 0 0 318 0 640Z'
  return (
    <g transform="translate(1570 1170) rotate(45)">
      <defs>
        <radialGradient id={id} cx=".12" cy=".48" r=".36">
          <stop stopColor={dark ? '#466ad4' : '#558dff'} />
          <stop offset="1" stopColor={dark ? '#304c9c' : '#8abaff'} />
        </radialGradient>
        <radialGradient id={id + 'warm'} cx=".02" cy=".49" r=".18">
          <stop stopColor="#ffdb51" />
          <stop offset=".5" stopColor="#ff7768" stopOpacity=".85" />
          <stop offset="1" stopColor="#ff6961" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id + 'green'} cx=".14" cy=".63" r=".16">
          <stop stopColor="#40cb8f" />
          <stop offset="1" stopColor="#48cf8a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g className="ab-wave" opacity={dark ? .33 : .26}>
        <path fill={'url(#' + id + ')'} d={star} />
        <path fill={'url(#' + id + 'warm)'} d={star} />
        <path fill={'url(#' + id + 'green)'} d={star} />
      </g>
      <path visibility="hidden" d="M-120.53 291.88 C-242.26 122.24 -440.36 0 -640 0 C-440.36 0 -242.26 -122.24 -120.53 -291.88"
        data-flight="12" color={dark ? '#99caff' : '#4a78d6'} />
    </g>
  )
}

function Rays({ dark, id }: Motif) {
  const arms = [[1100, 80], [620, 42], [910, 64], [760, 48], [980, 74], [648, 51],
    [1080, 72], [710, 52], [900, 60], [800, 56], [1050, 75], [680, 46]]
  const grain = 'url(#' + id + ')'
  return (
    <>
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" width="32" height="29" patternTransform="rotate(24) scale(.56)">
          <path fill="none" d="M0 6Q9 3 11 10T22 14Q26 6 32 6M9 29Q7 16 1 17M9 0Q14 9 20 4M28 17Q19 18 19 27"
            stroke="#fff4df" strokeOpacity=".065" />
          <path fill="none" d="M0 8Q8 5 10 12T23 16Q25 10 32 8M21 28Q28 25 29 19M0 19Q7 22 9 28"
            stroke="#512519" strokeOpacity=".045" />
        </pattern>
      </defs>
      <g transform="translate(1676 1169)">
        {arms.map(([length, width], i) => {
          const line = 'M0 0 H-' + length
          const edge = 'M-145 0 H-' + length
          return <g key={i} transform={'rotate(' + (22.5 + i * 30) + ')'} strokeLinecap="round" strokeWidth={width}>
            <path d={line} stroke={i % 2 ? (dark ? '#613a2d' : '#e59a7f') : (dark ? '#884f3b' : '#f6b58b')} />
            <path d={line} stroke={grain} />
            <path visibility="hidden" d={edge} data-flight={i % 2 ? '7' : '12'} color={dark ? '#ffc597' : '#bd5e3c'} />
          </g>
        })}
      </g>
    </>
  )
}

const motifs = { ocean: Whale, mono: Ribbons, ink: Gemini, coffee: Rays }
export function CanvasArtwork({ accent, dark }: { accent: string; dark: boolean }) {
  const ref = useArtworkMotion(accent, dark)
  const id = 'ab-motif-' + React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const Shape = motifs[accent as keyof typeof motifs] ?? Whale
  return (
    <div ref={ref} className="ab-canvas-motif" data-motif={accent} aria-hidden="true">
      <svg viewBox="578 664 900 400" preserveAspectRatio="xMaxYMax meet" focusable="false">
        <Shape dark={dark} id={id} />
      </svg>
      <i className="ab-edge-glow" />
    </div>
  )
}
