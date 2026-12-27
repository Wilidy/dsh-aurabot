import React from './react.ts'
import { fmtTokens } from './format.ts'

declare const require: (name: '@number-flow/react') => typeof import('@number-flow/react')
const NumberFlow = typeof customElements === 'undefined' ? null : require('@number-flow/react').default

export const exactCount = new Intl.NumberFormat('zh-CN').format
const roll = { duration: 480, easing: 'cubic-bezier(.2,.8,.25,1)' }
const fade = { duration: 200, easing: 'ease-out' }

function Readout({ value, minDigits = 1, group = true }: {
  value: string | number | null | undefined
  minDigits?: number
  group?: boolean
}) {
  if (!NumberFlow) return <>{typeof value === 'number' ? group ? exactCount(value) : String(value).padStart(minDigits, '0') : value ?? '—'}</>
  const match = typeof value === 'string' ? /^([<>]?)(-?\d+)(\.\d+)?(K|M|B|%| KB| MB)?$/.exec(value) : null
  if (typeof value !== 'number' && !match) return <>{value ?? '—'}</>
  const n = match ? Number(match[2] + (match[3] ?? '')) : Number(value)
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return <>{value}</>
  const precision = match?.[3]?.length ? match[3].length - 1 : 0
  return <NumberFlow value={n} locales="zh-CN" isolate respectMotionPreference={false}
    prefix={match?.[1] || undefined} suffix={match?.[4]}
    format={{ useGrouping: group, minimumIntegerDigits: minDigits, minimumFractionDigits: precision, maximumFractionDigits: Math.max(precision, 3) }}
    spinTiming={roll} transformTiming={roll} opacityTiming={fade} />
}
export const FlowNumber = NumberFlow ? React.memo(Readout) : Readout

export function VersionText({ value, from }: { value: string; from?: string }) {
  const [ready, setReady] = React.useState(!from || from === value)
  React.useEffect(() => {
    if (ready) return
    const frame = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(frame)
  }, [ready])
  const version = String(ready ? value ?? '' : from)
  const [release, ...build] = version.split('+')
  const prefix = release.match(/^v/i)?.[0] ?? ''
  return <span aria-label={value} className="ab-version-number">
    {prefix}{release.slice(prefix.length).split(/(\b\d+\b)/).map((part, i) =>
      i % 2 && /^(0|[1-9]\d{0,14})$/.test(part)
        ? <FlowNumber key={i} value={Number(part)} group={false} /> : part)}
    {build.length > 0 && '+' + build.join('+')}
  </span>
}

export function CountText({ value }: { value: number }) {
  const full = exactCount(value)
  return <>
    <span className={value >= 10000 ? 'ab-count-full' : undefined}><FlowNumber value={value} /></span>
    {value >= 10000 && <span className="ab-count-short" data-hint={full} aria-label={full}>
      <FlowNumber value={fmtTokens(value)} />
    </span>}
  </>
}
