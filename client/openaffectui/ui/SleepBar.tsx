import * as React from 'react';
import { useMemo, type ReactNode } from 'react';

export type SleepStage = 'awake' | 'light' | 'deep' | 'rem';
export type SleepBarSegment = { start: string; end: string; stage: SleepStage };
export type SleepBarProps = {
  segments: SleepBarSegment[];
  from?: string;
  to?: string;
  labels: Record<SleepStage, string>;
  notes?: Partial<Record<SleepStage, string>>;
  ariaLabel: string;
  formatTime?: (iso: string) => string;
  empty?: ReactNode;
  rtl?: boolean;
  className?: string;
};

export const SLEEP_STAGES: readonly SleepStage[] = ['awake', 'light', 'deep', 'rem'];
const isStage = (s: unknown): s is SleepStage => SLEEP_STAGES.includes(s as SleepStage);

export type SleepBarItem = { stage: SleepStage;  offset: number;  width: number };
export type SleepBarLayout = { from: number; to: number; items: SleepBarItem[] };

export function sleepBarLayout(segments: SleepBarSegment[], from?: string, to?: string): SleepBarLayout | null {
  const spans = segments
    .map((s) => ({ stage: s.stage, s: Date.parse(s.start), e: Date.parse(s.end) }))
    .filter((s) => isStage(s.stage) && Number.isFinite(s.s) && Number.isFinite(s.e) && s.e > s.s);
  let a = from ? Date.parse(from) : NaN;
  let b = to ? Date.parse(to) : NaN;
  if (!Number.isFinite(a)) a = spans.length ? Math.min(...spans.map((s) => s.s)) : NaN;
  if (!Number.isFinite(b)) b = spans.length ? Math.max(...spans.map((s) => s.e)) : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  const span = b - a;
  const items = spans
    .map((x) => ({ stage: x.stage, s: Math.max(x.s, a), e: Math.min(x.e, b) }))
    .filter((x) => x.e > x.s)
    .sort((x, y) => x.s - y.s)
    .map((x) => ({ stage: x.stage, offset: ((x.s - a) / span) * 100, width: ((x.e - x.s) / span) * 100 }));
  return items.length ? { from: a, to: b, items } : null;
}

const clockFmt = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });
const defaultTime = (iso: string) => clockFmt.format(new Date(iso));

export function SleepBar({ segments, from, to, labels, notes, ariaLabel, formatTime = defaultTime, empty, rtl = true, className }: SleepBarProps) {
  const layout = useMemo(() => sleepBarLayout(segments, from, to), [segments, from, to]);
  if (!layout) return <>{empty ?? null}</>;
  const present = SLEEP_STAGES.filter((st) => layout.items.some((i) => i.stage === st));
  const fmt = (ms: number) => formatTime(new Date(ms).toISOString());
  return (
    <figure className={className ? `sleepbar ${className}` : 'sleepbar'} dir={rtl ? 'rtl' : 'ltr'}>
      <div className="sleepbar-chart" role="img" aria-label={ariaLabel}>
        <div className="sleepbar-track" aria-hidden="true">
          {layout.items.map((i, k) => (
            <span key={k} className="sleepbar-seg" data-stage={i.stage} style={{ insetInlineStart: `${i.offset}%`, inlineSize: `${i.width}%` }} />
          ))}
        </div>
        <div className="sleepbar-times" aria-hidden="true">
          <span>{fmt(layout.from)}</span>
          <span>{fmt(layout.to)}</span>
        </div>
      </div>
      <ul className="sleepbar-legend">
        {present.map((st) => (
          <li key={st}>
            <i className="sleepbar-sw" data-stage={st} aria-hidden="true" />
            <span>{labels[st]}</span>
            {notes?.[st] ? <span className="sleepbar-note">{notes[st]}</span> : null}
          </li>
        ))}
      </ul>
    </figure>
  );
}
