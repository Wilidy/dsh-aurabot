import * as React from 'react';
import type { JSX, ReactNode } from 'react';

export function QuizQuestion({ name, label, text, options, value, onChange, disabled, marks, className }: {
  name: string;
  label: ReactNode;
  text: ReactNode;
  options: ReactNode[];
  value: number | null;
  onChange: (index: number) => void;
  disabled?: boolean;
  marks?: ReactNode[];
  className?: string;
}): JSX.Element {
  const cls = ['qq', className ?? ''].filter(Boolean).join(' ');
  const marked = Boolean(marks?.length);
  return (
    <fieldset className={cls} disabled={disabled} data-marks={marked || undefined}>
      <legend className="qq-legend">{label}</legend>
      <p className="qq-text">{text}</p>
      <div className="qq-options">
        {options.map((option, i) => (
          <label key={i} className="qq-row" data-checked={value === i || undefined}>
            <input
              className="qq-radio" type="radio" name={name} value={i}
              checked={value === i} onChange={() => onChange(i)}
            />
            {marked ? <span className="qq-mark" aria-hidden="true">{marks?.[i]}</span> : null}
            <span className="qq-opt">{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
