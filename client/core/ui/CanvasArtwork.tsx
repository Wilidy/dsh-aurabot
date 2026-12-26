import React from './react.ts'
import { artworkClicks, artworkFrames, artworkIdle, backgroundClick } from './artwork-motion.ts'

type Motif = { dark: boolean; id: string }

function traceEdges(root: HTMLElement, box: HTMLElement, accent: string, angle: () => number) {
  const paths = Array.from(box.querySelectorAll<SVGPathElement>('.ab-edge-light'))
  const span = .24
  let current: SVGPathElement | undefined
  let trace: Animation | undefined
  let timer: ReturnType<typeof setTimeout>
  let frame = 0, x = 0, y = 0, index = 0
  let reverse = Math.random() < .5
  const dodge = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || !current || current.hasAttribute('data-dodging')) return
    x = event.clientX
    y = event.clientY
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const progress = trace?.effect?.getComputedTiming().progress
      if (!current || progress == null) return
      const matrix = current.getScreenCTM()
      if (!matrix) return
      const length = current.getTotalLength()
      const head = progress * (1 + span)
      for (let i = 0; i <= 10; i++) {
        const t = head - span * i / 10
        if (t < 0 || t > 1) continue
        const p = current.getPointAtLength(t * length).matrixTransform(matrix)
        if (Math.hypot(x - p.x, y - p.y) <= 76) {
          current.setAttribute('data-dodging', '')
          break
        }
      }
    })
  }
  const stop = () => {
    clearTimeout(timer)
    trace?.cancel()
    trace = undefined
    current = undefined
  }
  const launch = () => {
    if (document.hidden || !paths.length) return
    const cycle = accent === 'coffee' ? 2 : 1
    const offset = accent === 'coffee' ? angle() / 30 : 0
    current = paths[(index % cycle + paths.length - offset) % paths.length]
    current.removeAttribute('data-dodging')
    const duration = accent === 'mono' ? 10000 : 15000
    trace = current.animate([
      { strokeDashoffset: String(span), opacity: 0 },
      { opacity: .48, offset: .14 },
      { opacity: .48, offset: .86 },
      { strokeDashoffset: '-1', opacity: 0 },
    ], { duration, direction: reverse ? 'reverse' : 'normal' })
    if (++index % cycle === 0) reverse = !reverse
    trace.onfinish = () => {
      current = undefined
      timer = setTimeout(launch, 22000 + Math.random() * 18000)
    }
  }
  const reset = () => {
    stop()
    if (!document.hidden) timer = setTimeout(launch, 4000)
  }
  root.addEventListener('pointermove', dodge, { passive: true, capture: true })
  document.addEventListener('visibilitychange', reset)
  reset()
  return {
    pause(duration: number) {
      stop()
      timer = setTimeout(launch, duration + 12000)
    },
    dispose() {
      stop()
      root.removeEventListener('pointermove', dodge, true)
      document.removeEventListener('visibilitychange', reset)
      if (frame) cancelAnimationFrame(frame)
    },
  }
}

function useArtworkMotion(accent: string, dark: boolean) {
  const ref = React.useRef(null)
  React.useEffect(() => {
    const box: HTMLElement = ref.current
    const root = box?.closest?.<HTMLElement>('.ab-root')
    if (!root || !box.animate) return
    let motion: Animation | undefined
    const tapped = artworkClicks()
    const rotor = box.querySelector<SVGGElement>('.ab-knot-turn') ?? box
    let angle = 0
    const edges = traceEdges(root, box, accent, () => angle)
    let lastMotion = -Infinity
    const play = () => {
      const now = performance.now()
      if (now - lastMotion < 18000) return
      lastMotion = now
      const next = artworkFrames(accent, angle)
      angle = next.angle
      if (accent === 'mono' || accent === 'coffee') edges.pause(next.duration)
      motion?.cancel()
      motion = rotor.animate(next.transforms.map(transform => ({
        transform, easing: 'cubic-bezier(.4,0,.25,1)',
      })), { duration: next.duration, fill: 'forwards' })
      motion.onfinish = () => {
        if (accent === 'mono') angle = 0
        rotor.style.transform = angle ? 'rotate(' + angle + 'deg)' : ''
        motion?.cancel()
      }
    }
    const idle = artworkIdle(box.ownerDocument, play)
    const react = (event: MouseEvent) => {
      if (document.hidden || !tapped(performance.now(), backgroundClick(event))) return
      play()
      idle.schedule()
    }
    root.addEventListener('click', react, true)
    return () => {
      idle.dispose()
      edges.dispose()
      root.removeEventListener('click', react, true)
      rotor.style.transform = ''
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
      <path d={fin} className="ab-edge-light" pathLength="1" color={dark ? "#88caff" : "#497fde"} />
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
        {[0, 60, 120, 180, 240, 300].map(angle => <path key={angle} transform={'rotate(' + angle + ')'} className="ab-edge-light" pathLength="1" color={dark ? '#efefff' : '#737389'}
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
      <path className="ab-edge-light" pathLength="1" d="M-120.53 291.88 C-242.26 122.24 -440.36 0 -640 0 C-440.36 0 -242.26 -122.24 -120.53 -291.88"
        color={dark ? '#99caff' : '#4a78d6'} />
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
          const edge = 'M-145 ' + (-width / 2) + ' H-' + length
          return <g key={i} transform={'rotate(' + (22.5 + i * 30) + ')'} strokeLinecap="round" strokeWidth={width}>
            <path d={line} stroke={i % 2 ? (dark ? '#613a2d' : '#e59a7f') : (dark ? '#884f3b' : '#f6b58b')} />
            <path d={line} stroke={grain} />
            <path className="ab-edge-light" pathLength="1" d={edge} color={dark ? '#ffc597' : '#bd5e3c'} />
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
    </div>
  )
}
