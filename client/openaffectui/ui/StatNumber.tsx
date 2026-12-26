import * as React from 'react';
import type { ReactNode } from 'react';

export function StatNumber({ value, label, unit, empty, size = 'big', className }: {
  value: number | null | undefined;
  label?: ReactNode;
  unit?: string;
  empty?: ReactNode;
  size?: 'big' | 'small';
  className?: string;
}) {
  const none = value == null || !Number.isFinite(value) || value === 0;
  const cls = ['statnum', `statnum-${size}`, none ? 'is-empty' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <span className={cls}>
      {none ? (
        <span className="statnum-empty">{empty ?? (size === 'small' ? '—' : 'هیچی')}</span>
      ) : (
        <span className="statnum-v">{Math.round(value).toLocaleString('fa-IR')}{unit ? <span className="statnum-unit">{unit}</span> : null}</span>
      )}
      {label ? <span className="statnum-label">{label}</span> : null}
    </span>
  );
}
