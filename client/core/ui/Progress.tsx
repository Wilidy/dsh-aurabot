import type { CSSProperties } from 'react'
import React from './react.ts'
import { CountText, FlowNumber } from './CountText.tsx'

export function StepProgress({ label, step, total }: { label: string; step: number; total: number }) {
  if (!Number.isInteger(total) || total < 1) return null
  const current = Math.min(total, Math.max(1, Math.trunc(step) || 1))
  return <div className="ab-steps" role="progressbar" data-ui="steps" aria-label={label}
    aria-valuemin={0} aria-valuemax={total} aria-valuenow={current}
    aria-valuetext={'第 ' + current + ' 步，共 ' + total + ' 步'}>
    {total <= 12 ? Array.from({ length: total }, (_, i) =>
      <i key={i} data-filled={i < current || undefined} />)
      : <i style={{ '--step-fill': current / total } as CSSProperties} />}
  </div>
}

export function ValueSwap({ value, title }: {
  value: string | number
  title?: string
}) {
  return <strong className="ab-value-swap" data-ui="value" title={title}>
    {typeof value === 'number' ? <CountText value={value} /> : <FlowNumber value={value} />}
  </strong>
}
