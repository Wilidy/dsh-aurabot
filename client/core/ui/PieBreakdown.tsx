import React, { useMemo, useState } from './react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { Seg } from './Controls.tsx'
import { Disclosure } from './Disclosure.tsx'
import { distribution, sector, type Portion } from './distribution.ts'
import { fmtUsageTokens } from './format.ts'
import { FlowNumber, CountText, exactCount as exact } from './CountText.tsx'

type BreakdownMode = { label: string; unit: string; rows: Portion[] }

export function share(part: number, whole: number) {
  if (!whole) return '—'
  const pct = part * 100 / whole
  if (pct > 0 && pct < .1) return '<0.1%'
  if (part < whole && pct > 99.9) return '>99.9%'
  return pct.toFixed(pct < 10 || (pct >= 99.5 && pct < 100) ? 1 : 0) + '%'
}

export function PieBreakdown({ title, modes, footer, limit = 4 }: {
  title: string
  modes: [BreakdownMode, ...BreakdownMode[]]
  footer?: import('react').ReactNode
  limit?: number
}) {
  const [mode, select] = useState(0)
  const current = modes[mode] || modes[0]
  return (
    <section className="ab-plot" data-ui="breakdown" aria-label={title}>
      <header>
        <strong>{title}</strong>
        {modes.length > 1 && (
          <Seg value={mode} sliding options={modes.map((item, value) => ({ label: item.label, value }))}
            tabs={{ label: title + '统计方式' }} onChange={select} />
        )}
      </header>
      <PieContent {...current} limit={limit} />
      {footer && <p className="ab-plot-caption">{footer}</p>}
    </section>
  )
}

function PieContent({ rows, unit, limit, label }: BreakdownMode & { limit: number }) {
  const [hover, highlight] = useState(null)
  const [pinned, pin] = useState(null)
  React.useLayoutEffect(() => { highlight(null); pin(null) }, [label])
  const { total, arcs, items } = useMemo(() => distribution(rows), [rows]) as ReturnType<typeof distribution>
  const key = hover ?? pinned
  const focused = items.find(row => row.key === key)
  const active = focused?.arc || arcs.find(arc => arc.key === key)
  const toggle = (id: string) => {
    highlight(null)
    pin(id === pinned ? null : id)
  }
  const renderItem = (row: typeof items[number]) => {
    const summary = [row.label, exact(row.value) + ' ' + unit, share(row.value, total), row.note].filter(Boolean).join(' · ')
    const content = (
      <>
        <i aria-hidden="true" style={{ background: row.arc.color }} />
        <span>{row.label}</span>
        <b>{unit.endsWith('Token') ? <FlowNumber value={fmtUsageTokens(row.value)} /> : <CountText value={row.value} />}</b>
        <small><FlowNumber value={share(row.value, total)} /></small>
      </>
    )
    const interaction = {
      onFocus: () => highlight(row.key), onBlur: () => highlight(null),
      onMouseEnter: () => highlight(row.key), onMouseLeave: () => highlight(null),
      'data-active': (focused ? focused === row : active === row.arc) || undefined,
    }
    if (row.details) return (
      <div key={row.key} {...interaction} className="ab-plot-group">
        <Disclosure label={<span className="ab-plot-item" data-hint={summary} aria-label={summary}>{content}</span>}
          children={row.details} />
      </div>
    )
    return (
      <Button variant="plain" key={row.key} type="button" className="ab-plot-item" title={summary}
        aria-pressed={pinned === row.key} aria-label={summary} {...interaction}
        onClick={() => toggle(row.key)}>
        {content}
      </Button>
    )
  }
  return (
    <div className="ab-plot-body" onMouseLeave={() => highlight(null)}>
      <figure>
        <svg viewBox="-100 -100 200 200" aria-hidden="true">
          {!total && <circle r="92" fill="var(--t-line)" />}
          {arcs.map(arc => (
            <path key={arc.key} d={sector(arc.start, arc.length)} fill={arc.color}
              opacity={active && active !== arc ? .45 : 1}
              onMouseEnter={() => highlight(arc.key)} onMouseLeave={() => highlight(null)}
              onClick={() => toggle(arc.key)}>
              <title>{arc.label} · {exact(arc.value)} {unit} · {share(arc.value, total)}</title>
            </path>
          ))}
        </svg>
        <figcaption aria-label={total ? exact(total) + ' ' + unit : '暂无记录'}>
          <b data-hint={exact(total)}>{unit.endsWith('Token') ? <FlowNumber value={fmtUsageTokens(total)} /> : <CountText value={total} />}</b> {total ? unit : '暂无记录'}
        </figcaption>
      </figure>
      <div className="ab-plot-list">
        {items.slice(0, limit).map(renderItem)}
        {items.length > limit && (
          <Disclosure key={label} label={'更多（' + (items.length - limit) + '）'} less="收起" className="ab-plot-more"
            onToggle={open => {
              highlight(null)
              if (!open && items.slice(limit).some(item => item.key === pinned)) pin(null)
            }}
            children={() => items.slice(limit).map(renderItem)} />
        )}
      </div>
    </div>
  )
}
