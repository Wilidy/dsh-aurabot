import * as React from 'react';
import { useEffect, useState, type CSSProperties } from 'react';

const AMPS = [0.35, 0.8, 0.55, 1, 0.4, 0.9, 0.3, 0.7, 0.95, 0.5, 0.25, 0.75, 0.6, 0.9, 0.45, 0.85, 0.3, 0.65, 1, 0.4];
const WAVE = (() => {
  const step = 100 / AMPS.length;
  let d = 'M0 10';
  for (let copy = 0; copy < 2; copy++) {
    AMPS.forEach((amp, i) => {
      const x = copy * 100 + i * step;
      const y = 10 + (i % 2 ? 1 : -1) * amp * 8.5;
      d += ` Q${(x + step / 2).toFixed(2)} ${y.toFixed(2)} ${(x + step).toFixed(2)} 10`;
    });
  }
  return d;
})();

export function StrikeSwap({ from, to, delay = 500, typeSpeed = 60, wave = true, quiet = false, className }: {
  from: string;
  to: string;
  delay?: number;
  typeSpeed?: number;
  wave?: boolean;
  quiet?: boolean;
  className?: string;
}) {
  const letters = Array.from(to);
  const [typed, setTyped] = useState(0);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (quiet) return;
    const start = delay + 950;
    const timers = letters.map((_, i) => window.setTimeout(() => setTyped(i + 1), start + i * typeSpeed));
    timers.push(window.setTimeout(() => setDone(true), start + letters.length * typeSpeed + 250));
    return () => timers.forEach(clearTimeout);
  }, [to, delay, typeSpeed, quiet]);

  if (quiet) {
    return (
      <span className={['strike-swap', 'strike-swap-quiet', className].filter(Boolean).join(' ')}
        style={{ '--ss-delay': `${delay}ms` } as CSSProperties}>
        <span className="strike-swap-old" aria-hidden="true">
          <s>{from}</s>
          <svg className="strike-swap-slash" viewBox="0 0 100 40" preserveAspectRatio="none">
            <path pathLength={1} d="M99 35 C72 28, 38 15, 1 4" />
          </svg>
        </span>{' '}
        <span>{to}</span>
      </span>
    );
  }

  return (
    <span className={['strike-swap', className].filter(Boolean).join(' ')} data-done={done || undefined}
      style={{ '--ss-delay': `${delay}ms` } as CSSProperties}>
      <span className="strike-swap-old" aria-hidden="true">
        <s>{from}</s>
        <svg className="strike-swap-pen" viewBox="0 0 100 20" preserveAspectRatio="none">
          <path pathLength={1} d="M97 9.5 C80 7, 62 12.5, 44 9 S14 11.5, 2 8.5" />
          <path pathLength={1} d="M5 13 C24 10.5, 46 15, 66 11.5 S88 13.5, 99 11" />
        </svg>
      </span>{' '}
      <span className="strike-swap-new">
        <span className="strike-swap-ghost">{to}</span>
        <span className="strike-swap-typed" aria-hidden="true">
          {letters.slice(0, typed).join('')}<i className="strike-swap-caret" />
        </span>
        {wave ? (
          <span className="strike-swap-wave" aria-hidden="true">
            <svg viewBox="0 0 200 20" preserveAspectRatio="none"><path d={WAVE} /></svg>
          </span>
        ) : null}
      </span>
    </span>
  );
}
