import * as React from 'react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export type UsagePeriod = { id: string; label: string };

export function PeriodSwitch({ periods, value, onChange, label }: {
  periods: UsagePeriod[]; value: string; onChange: (id: string) => void; label: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const [ready, setReady] = useState(false);
  const idx = Math.max(0, periods.findIndex((p) => p.id === value));

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const place = () => {
      const b = refs.current[idx];
      if (!b) return;
      track.style.setProperty('--um-x', `${b.offsetLeft}px`);
      track.style.setProperty('--um-w', `${b.offsetWidth}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(track);
    return () => ro.disconnect();
  }, [idx, periods]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const fwd = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    let n = idx;
    if (e.key === fwd || e.key === 'ArrowDown') n = (idx + 1) % periods.length;
    else if (e.key === back || e.key === 'ArrowUp') n = (idx - 1 + periods.length) % periods.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = periods.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    onChange(periods[n].id);
    refs.current[n]?.focus();
  };

  return (
    <div className="um-switch" role="radiogroup" aria-label={label} onKeyDown={onKey} ref={trackRef} data-ready={ready || undefined}>
      <span className="um-pill" aria-hidden="true" />
      {periods.map((p, i) => (
        <button
          key={p.id}
          ref={(el) => { refs.current[i] = el; }}
          type="button"
          role="radio"
          className="um-opt"
          aria-checked={p.id === value}
          tabIndex={i === idx ? 0 : -1}
          onClick={() => onChange(p.id)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

export function StateButton({ solid, label, onClick }: { solid: boolean; label: string; onClick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const lastW = useRef<number | null>(null);
  const wasSolid = useRef(solid);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.width = '';
    const w = el.getBoundingClientRect().width;
    const prev = lastW.current;
    lastW.current = w;
    if (prev === null || Math.abs(prev - w) < 0.5) return;
    el.style.width = `${prev}px`;
    void el.offsetWidth;
    el.style.width = `${w}px`;
  }, [label]);

  useEffect(() => {
    const el = ref.current;
    if (solid && !wasSolid.current && el && typeof el.animate === 'function') {
      el.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.07)', offset: 0.45 }, { transform: 'scale(0.98)', offset: 0.75 }, { transform: 'scale(1)' }],
        { duration: 460, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', delay: 120 },
      );
    }
    wasSolid.current = solid;
  }, [solid]);

  return (
    <button
      ref={ref}
      type="button"
      className="um-btn"
      data-solid={solid || undefined}
      onClick={onClick}
      onTransitionEnd={(e) => { if (e.propertyName === 'width') e.currentTarget.style.width = ''; }}
    >
      <span key={label} className="um-btn-l">{label}</span>
    </button>
  );
}
