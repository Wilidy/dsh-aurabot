import * as React from 'react';
import type { ReactNode } from 'react';
import { Chip } from './Chip';

export type DayRowCell = {
  label: string;
  value: ReactNode;
  tone?: 'flag';
  hint?: string;
};
export type DayRowItem = {
  id: string;
  label: ReactNode;
  sub?: ReactNode;
  cells: DayRowCell[];
  tag?: ReactNode;
  muted?: boolean;
  note?: ReactNode;
};
export type DayRowsProps = {
  rows: DayRowItem[];
  label: string;
  empty?: ReactNode;
  className?: string;
};

export function DayRows({ rows, label, empty, className }: DayRowsProps) {
  if (!rows.length) return <>{empty ?? null}</>;
  return (
    <ul className={className ? `dayrows ${className}` : 'dayrows'} aria-label={label}>
      {rows.map((r) => (
        <li key={r.id} className="dayrow" data-muted={r.muted || undefined}>
          <div className="dayrow-head">
            <div className="dayrow-when">
              <strong className="dayrow-label">{r.label}</strong>
              {r.sub ? <span className="dayrow-sub">{r.sub}</span> : null}
            </div>
            {r.tag ? <Chip tone="busy">{r.tag}</Chip> : null}
          </div>
          {r.muted && r.note ? <p className="dayrow-note">{r.note}</p> : (
            <dl className="dayrow-cells">
              {r.cells.map((c, i) => (
                <div key={i} className="dayrow-cell" data-tone={c.tone}>
                  <dt>{c.label}</dt>
                  <dd>{c.value}{c.hint ? <span className="dayrow-hint">{c.hint}</span> : null}</dd>
                </div>
              ))}
            </dl>
          )}
        </li>
      ))}
    </ul>
  );
}
