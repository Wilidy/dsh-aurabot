import * as React from 'react';
import { Check } from '../icons';
import { faNum } from './digits';

export function Stepper({
  steps, current, variant = 'dots', label = 'مرحله‌ها', className,
}: {
  steps: string[];
  current: number;
  variant?: 'dots' | 'bar';
  label?: string;
  className?: string;
}) {
  const total = steps.length;
  const at = Math.min(Math.max(current, 0), total);
  const cls = ['stp', `stp-${variant}`, className ?? ''].filter(Boolean).join(' ');
  const text = at >= total ? 'همه‌ی مرحله‌ها انجام شد' : `مرحله‌ی ${faNum(at + 1)} از ${faNum(total)}${steps[at] ? `: ${steps[at]}` : ''}`;

  if (variant === 'bar') {
    return (
      <div className={cls} role="group" aria-label={label}>
        <div className="stp-segs" aria-hidden="true">
          {steps.map((_, i) => <i key={i} className="stp-seg" data-state={i < at ? 'done' : i === at ? 'now' : 'todo'} />)}
        </div>
        <span className="stp-sr">{text}</span>
      </div>
    );
  }
  return (
    <ol className={cls} aria-label={label}>
      {steps.map((s, i) => {
        const state = i < at ? 'done' : i === at ? 'now' : 'todo';
        return (
          <li key={i} className="stp-item" data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
            <span className="stp-dot" aria-hidden="true">{state === 'done' ? <Check size={14} strokeWidth={2.4} /> : faNum(i + 1)}</span>
            <span className="stp-name">{s}</span>
            <span className="stp-sr">{state === 'done' ? ' (انجام شد)' : state === 'now' ? ' (مرحله‌ی فعلی)' : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}
