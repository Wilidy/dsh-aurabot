import * as React from 'react';
import { faNum } from './digits';
import { cx } from './yv';

export const WEEKDAY_LETTERS = ['ی', 'د', 'س', 'چ', 'پ', 'ج', 'ش'] as const;

const AREA = 96;

export function WeekBars({ values, endWeekday, labels, today, bandLow, bandHigh, min, max, format, label, className }: {
  values: (number | null)[];
  endWeekday?: number;
  labels?: string[];
  today?: number;
  bandLow?: number;
  bandHigh?: number;
  min?: number;
  max?: number;
  format?: (v: number) => string;
  label?: string;
  className?: string;
}) {
  const days = values.slice(0, 7);
  const end = endWeekday ?? new Date().getDay();
  const nowIdx = today ?? days.length - 1;
  const hasBand = bandLow != null && bandHigh != null && bandHigh > bandLow;
  const nums = [...days.flatMap((v) => (v == null ? [] : [v])), ...(hasBand ? [bandLow!, bandHigh!] : [])];
  const lo = nums.length ? Math.min(...nums) : 0;
  const hi = nums.length ? Math.max(...nums) : 1;
  const span = hi - lo || 1;
  const y0 = min ?? lo - span * 0.6;
  const y1 = max ?? hi + span * 0.15;
  const f = (v: number) => Math.min(1, Math.max(0, (v - y0) / (y1 - y0 || 1)));
  const txt = format ?? ((v: number) => String(faNum(Math.round(v * 10) / 10)));
  const letter = (i: number) => labels?.[i] ?? WEEKDAY_LETTERS[(((end - (days.length - 1 - i)) % 7) + 7) % 7];
  return (
    <div className={cx('v3', 'v3-wk', className)} role="list" aria-label={label}>
      {days.map((v, i) => (
        <div key={i} className="v3-wk-col" role="listitem" data-today={i === nowIdx || undefined} aria-label={`${letter(i)} ${v == null ? '—' : txt(v)}`}>
          <div className="v3-wk-plot">
            {hasBand ? <span className="v3-wk-band" style={{ insetBlockEnd: `${f(bandLow!) * AREA}px`, blockSize: `${(f(bandHigh!) - f(bandLow!)) * AREA}px` }} /> : null}
            <i className="v3-wk-bar" data-empty={v == null || undefined} style={{ blockSize: v == null ? '4px' : `${Math.max(4, f(v) * AREA)}px` }} />
            <span className="v3-wk-v" style={{ insetBlockEnd: `${(v == null ? 4 : Math.max(4, f(v) * AREA)) + 4}px` }}>{v == null ? '—' : txt(v)}</span>
          </div>
          <span className="v3-wk-d">{letter(i)}</span>
        </div>
      ))}
    </div>
  );
}
