import React, { useId, useRef } from './react.ts'
import { animateBrand, rays } from './brand-motion.ts'
import type { navigationBrand } from '../../tabs/system/theme-state.ts'

type Brand = ReturnType<typeof navigationBrand>

function Triangle({ dark }: { dark: boolean }) {
  const id = 'ab-triangle-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  return (
    <svg viewBox="0 0 24 24">
      <defs>
        <linearGradient id={id} x1="0" y1=".72" x2=".94" y2=".6">
          <stop stopColor={dark ? '#61e4d8' : '#09b5b6'} />
          <stop offset=".4" stopColor={dark ? '#62acff' : '#2876ff'} />
          <stop offset=".72" stopColor={dark ? '#b29cff' : '#8862ef'} />
          <stop offset="1" stopColor={dark ? '#ffafac' : '#fb7687'} />
        </linearGradient>
      </defs>
      <path fill={'url(#' + id + ')'} d="M9.402 3.8a3 3 0 0 1 5.196 0l7.5 12.99a3 3 0 0 1-2.598 4.5h-15a3 3 0 0 1-2.598-4.5Z" />
    </svg>
  )
}

function Glyph({ icon, dark }: Brand) {
  if (Array.isArray(icon)) return (
    <svg viewBox="0 0 24 24">
      {icon.map(({ d, fill }, i) => <path key={i} d={d} fill={fill} />)}
    </svg>
  )
  if (icon === 'ink') return <Triangle dark={dark} />
  if (icon === 'coffee') return (
    <svg viewBox="0 0 24 24" fill={dark ? '#f29169' : '#ce613b'}>
      <path d={rays} />
    </svg>
  )
  if (icon === 'mono') return (
    <svg viewBox="0 0 24 24" fill="none" stroke={dark ? '#f6f6f6' : '#121213'} strokeWidth="2.4" strokeLinejoin="round">
      <path transform="translate(1.2 1.2) scale(.9)" d="M4.5 5.1C5.28 .82 10.75 -.96 14.226 2.055C18.322 .59 22.599 4.437 21.726 8.955C25.042 11.77 23.849 17.397 19.5 18.9C18.72 23.18 13.25 24.96 9.774 21.945C5.678 23.41 1.401 19.563 2.274 15.045C-1.042 12.23 .151 6.603 4.5 5.1Z" />
    </svg>
  )
  if (icon === 'ocean') return (
    <svg viewBox="0 0 24 24" fill="none" stroke={dark ? '#74a6ff' : '#0964e5'} strokeWidth="1.9" strokeLinejoin="round">
      <path d="M1.65 11.18C1.65 7.83 4.08 5.56 7.38 5.56C12.24 5.56 13.4 10.47 16.47 10.47L16.98 8.84C15.29 7.64 14.95 5.31 15.71 3.54Q18.36 4.04 19.09 6.59Q20.7 5.23 22.62 5.61Q22.7 8.74 20 9.83C19.53 12.66 18.13 15.09 16.16 16.88L17.56 18.6Q15.75 18.99 13.97 18.48Q12.15 19.49 9.95 19.49C5.26 19.49 1.65 15.86 1.65 11.18Z" />
    </svg>
  )
  return (
    <svg viewBox="0 0 40 40" fill="currentColor">
      <path fillRule="evenodd" d="
        M3 23C3 15.8 8.6 11.6 15.2 11.6C22.9 11.6 24.9 18.3 29.9 18.7
        C29.9 16.7 29.6 15.5 28.1 14.8C24.6 13.3 23.1 10.4 23.2 7.5
        Q23.2 6.4 24.3 6.6C27.6 7.1 29.5 8.6 30.5 10.7
        C31.4 7.8 33.7 5.4 36.8 4.6Q38 4.3 38 5.6C38 10.1 36.4 13.3 32.9 15
        C34.4 26.5 27.2 33.3 15.8 33.3Q14 33.3 12.3 33L6.1 35.9
        Q4.6 36.6 4.9 34.9L6 30.1Q3 27.3 3 23Z
        M8.6 20a1.75 1.75 0 0 1 3.5 0v2.5a1.75 1.75 0 0 1-3.5 0Z
        M16 20a1.75 1.75 0 0 1 3.5 0v2.5a1.75 1.75 0 0 1-3.5 0Z
        M16 29.7Q25.4 29.7 29.2 22.1Q29.6 21.1 28.6 21.9Q23.7 26.4 16 28.7Q14.8 29.2 16 29.7Z" />
      <path d="M12.8 2.4Q13.3 1.2 13.8 2.4Q14.6 4.7 17 5.3Q18.1 5.8 17 6.3Q14.6 7 13.8 9.2Q13.3 10.4 12.8 9.2Q12 7 9.6 6.3Q8.5 5.8 9.6 5.3Q12 4.7 12.8 2.4Z" />
    </svg>
  )
}

export function BrandMark({ brand, size = 34 }: { brand: Brand; size?: number }) {
  const root = useRef(null)
  const previous = useRef(null)
  const identity = React.useMemo(() => JSON.stringify([brand.icon, brand.dark]), [brand.icon, brand.dark])
  React.useLayoutEffect(() => {
    const svg = root.current?.lastElementChild
    if (!svg?.cloneNode) return
    const old = previous.current
    previous.current = svg.cloneNode(true)
    if (!old || old.isEqualNode(svg)) return
    const stop = animateBrand(old, svg)
    return () => {
      previous.current = stop?.() ?? previous.current
    }
  }, [identity])
  const dimension = brand.icon ? '100%' : size
  return (
    <span ref={root} className="ab-brand-mark" data-ui="brand" aria-hidden="true" style={{ width: dimension, height: dimension }}>
      <Glyph key={identity} {...brand} />
    </span>
  )
}
