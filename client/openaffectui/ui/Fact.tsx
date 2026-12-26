import * as React from 'react';
import type { ReactNode } from 'react';

export function Fact({ icon, label, value, note, wide, tone, children }: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  note?: ReactNode;
  wide?: boolean;
  tone?: 'accent';
  children?: ReactNode;
}) {
  return (
    <div className="fact" data-wide={wide || undefined} data-tone={tone}>
      <span className="fact-ic" aria-hidden="true">{icon}</span>
      <div className="fact-body">
        <span className="fact-label">{label}</span>
        <strong className="fact-value">{value}</strong>
        {note ? <span className="fact-note">{note}</span> : null}
        {children}
      </div>
    </div>
  );
}

export function FactGrid({ children, className, cols }: { children?: ReactNode; className?: string;  cols?: 2 | 3 }) {
  return <div className={className ? `fact-grid ${className}` : 'fact-grid'} data-cols={cols === 3 ? 3 : undefined}>{children}</div>;
}
