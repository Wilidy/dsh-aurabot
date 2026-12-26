import * as React from 'react'

type MeterProps = { label: string; max?: number; className?: string } & (
  | { role?: 'meter'; value: number }
  | { role: 'progressbar'; value?: number }
)

export function Meter({ value, max = 100, label, role = 'meter', className }: MeterProps) {
  const limit = Number.isFinite(max) && max > 0 ? max : 100
  const pending = role === 'progressbar' && !Number.isFinite(value)
  const current = Math.min(limit, Math.max(0, Number.isFinite(value) ? Number(value) : 0))
  return (
    <div className={className ? 'meter ' + className : 'meter'} role={role}
      aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={pending ? undefined : current}>
      <div className={pending ? 'meter-fill pending' : 'meter-fill'}
        style={pending ? undefined : { transform: 'scaleX(' + current / limit + ')' }} />
    </div>
  )
}
