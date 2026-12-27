import React from './react.ts'
import { IconButton } from '../../affectui/IconButton.tsx'

const paths = {
  add: 'M5 12h14M12 5v14',
  power: 'M12 2v10M6.5 5a9 9 0 1 0 11 0',
  refresh: 'M20 4v6h-6M4 20v-6h6M20 10a8 8 0 0 0-15-2M4 14a8 8 0 0 0 15 2',
  rename: 'M14 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M9 15l1-4 9-9 3 3-9 9z',
  copy: 'M8 10q0-2 2-2h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2zM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1',
  remove: 'M3 6h18M9 6V3h6v3M5 6l1 14h12l1-14M10 10v6M14 10v6',
  instances: 'M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',
  connect: 'M9 3v5m6-5v5M5 8h14M7 8v4a5 5 0 0 0 10 0V8m-5 9v4',
  test: 'M3 12h5l3-8 3 16 3-8h4',
  uninstall: 'M3 7l9-5 9 5-9 5zM3 7v10l9 5V12M17 14l5 5m0-5-5 5',
  close: 'M6 6l12 12M18 6L6 18',
}

export function ActionIcon({ icon, label, title, ...props }: { icon: keyof typeof paths, label: string, [key: string]: any }) {
  const hint = title && title !== label ? title : undefined
  return <IconButton label={label} size="sm" className="ab-action-icon" data-action={icon} data-hint={hint ? label + ' · ' + hint : label}
    aria-description={hint} {...props} icon={
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[icon]} />
    </svg>} caption={
    <span className="ab-action-label" aria-hidden="true">{label}
      {hint && <small>{hint}</small>}
    </span>} />
}
