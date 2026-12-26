import * as React from 'react';
import type { JSX } from 'react';

export function QuestionDots({ count, current, done, onPick, label, className }: {
  count: number;
  current: number;
  done: (index: number) => boolean;
  onPick?: (index: number) => void;
  label: (index: number) => string;
  className?: string;
}): JSX.Element {
  return (
    <nav className={['qd', className ?? ''].filter(Boolean).join(' ')} aria-label="سؤال‌ها">
      {Array.from({ length: count }, (_, i) => {
        const state = i === current ? 'current' : done(i) ? 'done' : 'todo';
        return onPick ? (
          <button key={i} type="button" className="qd-dot" data-state={state} aria-label={label(i)}
            aria-current={i === current ? 'step' : undefined} onClick={() => onPick(i)} />
        ) : (
          <span key={i} className="qd-dot" data-state={state} role="img" aria-label={label(i)} />
        );
      })}
    </nav>
  );
}
