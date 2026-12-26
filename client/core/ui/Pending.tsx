import React from './react.ts'
import { Skeleton, ShimmerText } from '../../affectui/ShimmerLoader.tsx'
import { Spinner } from '../../affectui/Spinner.tsx'
import { Btn } from './Controls.tsx'

export function Pending({ label, inline = false }: { label: string; inline?: boolean }) {
  return <span role="status" aria-atomic="true" data-ui="pending" className={'ab-pending' + (inline ? ' inline' : '')}>
    <ShimmerText>{label}</ShimmerText>
    <Spinner size={17} />
  </span>
}

export function LoadSkeleton({ label, layout = 'rows' }: {
  label: string
  layout?: 'cards' | 'rows' | 'database'
}) {
  return <div className="ab-load-skeleton" data-layout={layout} role="status" aria-label={label}>
    {layout === 'database' && <Skeleton height="100%" radius={12} />}
    <div>
      {layout === 'cards' ? <>
        <Skeleton height={140} radius={16} />
        <Skeleton height={200} radius={16} />
      </> : [68, 92, 84, 57, 78, 96, 68, 85].map((width, i) =>
        <Skeleton key={i} height={14} width={width + '%'} />)}
    </div>
  </div>
}

export function RetryNotice({ message, retry, disabled }: {
  message: string
  retry: () => void
  disabled?: boolean
}) {
  return <div className="ab-note warn ab-retry" role="alert" data-ui="retry">
    <span>{message}</span>
    <Btn small disabled={disabled} onClick={retry}>重试</Btn>
  </div>
}
