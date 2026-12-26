import * as React from 'react';
import type { JSX, ReactNode } from 'react';

export function FlashCard({ front, back, flipped = false, onFlip, label, frontTag, backTag, hint, stack = 0, className, inline }: {
  front: ReactNode;
  back?: ReactNode;
  flipped?: boolean;
  inline?: boolean;
  onFlip?: () => void;
  label?: ReactNode;
  frontTag?: ReactNode;
  backTag?: ReactNode;
  hint?: ReactNode;
  stack?: number;
  className?: string;
}): JSX.Element {
  const cls = ['fc', className ?? ''].filter(Boolean).join(' ');
  const depth = Math.max(0, Math.min(2, Math.floor(stack)));
  const body = (
    <>
      {label != null ? <span className="fc-label">{label}</span> : null}
      <span className="fc-stage" data-stack={depth || undefined}>
        <span className="fc-inner">
          <span className="fc-face" data-side="front" aria-hidden={flipped ? true : undefined} inert={flipped}>
            {frontTag != null ? <span className="fc-tag">{frontTag}</span> : <span />}
            <span className="fc-body">{front}</span>
            {hint != null ? <span className="fc-hint">{hint}</span> : <span />}
          </span>
          {back != null && <span className="fc-face" data-side="back" aria-hidden={!flipped ? true : undefined} inert={!flipped}>
            {backTag != null ? <span className="fc-tag">{backTag}</span> : <span />}
            <span className="fc-body">{back}</span>
            <span />
          </span>}
        </span>
      </span>
    </>
  );

  if (inline) return <span className={cls} data-flipped={flipped || undefined}>{body}</span>;
  if (!onFlip) {
    return <div className={cls} data-flipped={flipped || undefined}>{body}</div>;
  }
  return (
    <button type="button" className={cls} data-flipped={flipped || undefined} aria-pressed={flipped} onClick={onFlip}>
      {body}
    </button>
  );
}
