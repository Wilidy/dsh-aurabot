import * as React from 'react';
import type { ReactNode } from 'react';

export function ToggleChips<V extends string>({
  label, options, value, onChange, multiple, required, id, className,
}: {
  label: string;
  options: { value: V; label: ReactNode; icon?: ReactNode }[];
  value: V[];
  onChange: (next: V[]) => void;
  multiple?: boolean;
  required?: boolean;
  id?: string;
  className?: string;
}) {
  const tap = (v: V) => {
    const on = value.includes(v);
    if (multiple) onChange(on ? value.filter((x) => x !== v) : [...value, v]);
    else onChange(on ? (required ? value : []) : [v]);
  };
  return (
    <div id={id} tabIndex={id ? -1 : undefined} className={['tchips', className ?? ''].filter(Boolean).join(' ')} role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button key={o.value} type="button" className="tchip" aria-pressed={on} onClick={() => tap(o.value)}>
            {o.icon ? <span className="tchip-ic" aria-hidden="true">{o.icon}</span> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
