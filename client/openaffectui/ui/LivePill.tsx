import * as React from 'react';
import { cx, toFaDigits } from './yv';

export type LivePillState = 'idle' | 'measuring' | 'done' | 'failed';

const DEFAULT_TEXT: Record<LivePillState, string> = {
  idle: 'اندازه بگیر',
  measuring: 'در حال اندازه‌گیری…',
  done: '',
  failed: 'نشد، دوباره امتحان کن',
};

export function LivePill({ state, name, value, unit, text, onClick, className }: {
  state: LivePillState;
  name?: string;
  value?: string;
  unit?: string;
  text?: string;
  onClick?: () => void;
  className?: string;
}) {
  const label = text ?? (state === 'done' ? '' : DEFAULT_TEXT[state]);
  const busy = state === 'measuring';
  return (
    <button
      type="button" className={cx('v3', 'v3-pill', className)} data-state={state}
      data-tone={state === 'done' ? 'calm' : state === 'failed' ? 'attn' : 'neutral'}
      onClick={onClick} disabled={busy || !onClick} aria-live="polite" aria-busy={busy || undefined}
    >
      <span className="v3-pill-dot" aria-hidden="true" />
      {name ? <span className="v3-pill-name">{name}</span> : null}
      {state === 'done' && value != null ? (
        <span className="v3-pill-val"><b>{toFaDigits(value)}</b>{unit ? <i>{unit}</i> : null}</span>
      ) : <span className="v3-pill-txt">{label}</span>}
    </button>
  );
}
