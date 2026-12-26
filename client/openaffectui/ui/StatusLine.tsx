import * as React from 'react';
import { cx, toFaDigits } from './yv';
import type { V3Tone } from './v3';

export function StatusLine({ text, tone = 'calm', chip, chipTone, className }: {
  text: string;
  tone?: V3Tone;
  chip?: string;
  chipTone?: V3Tone;
  className?: string;
}) {
  return (
    <div className={cx('v3', 'v3-status', className)} data-tone={tone}>
      <span className="v3-status-dot" aria-hidden="true" />
      <b className="v3-status-text">{toFaDigits(text)}</b>
      {chip ? (
        <span className="v3-status-chip" data-tone={chipTone}>
          {chipTone ? <span className="v3-status-cdot" aria-hidden="true" /> : null}
          {toFaDigits(chip)}
        </span>
      ) : null}
    </div>
  );
}
