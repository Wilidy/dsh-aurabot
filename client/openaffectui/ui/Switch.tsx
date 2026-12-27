import * as React from 'react';
import type { ReactNode } from 'react';

export function Switch({ label, hint, checked, onChange, prominent, compact, disabled, icon, id, className, title, trackOnly, trackProps }: {
  label: ReactNode;
  title?: string;
  trackOnly?: boolean;
  trackProps?: React.HTMLAttributes<HTMLButtonElement>;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  prominent?: boolean;
  compact?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <button
      {...trackProps}
      id={id} type="button" role="switch" data-hint={title}
      aria-description={title !== label ? title : undefined}
      aria-label={trackOnly && typeof label === 'string' ? label : undefined}
      aria-checked={checked} disabled={disabled} onClick={() => !disabled && onChange(!checked)}
      className={['sw', prominent ? 'sw-big' : '', compact ? 'sw-sm' : '', className ?? ''].filter(Boolean).join(' ')}
    >
      {icon ? <span className="sw-ic" aria-hidden="true">{icon}</span> : null}
      {!trackOnly && <span className="sw-text">
        <span className="sw-label">{label}</span>
        {hint && !compact ? <span className="sw-hint">{hint}</span> : null}
      </span>}
      <span className="sw-track" aria-hidden="true"><span className="sw-knob" /></span>
    </button>
  );
}
