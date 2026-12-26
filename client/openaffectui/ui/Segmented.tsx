import * as React from 'react';
import { useRef, type CSSProperties, type KeyboardEvent } from 'react';

export function Segmented<T>({ label, value, options, onChange, size = 'md', block, className, measured, tabs, disabled, sliding, renderOption }: {
  label?: string;
  measured?: React.Ref<HTMLDivElement>;
  tabs?: { label: string; id?: string; panel?: string };
  disabled?: boolean;
  sliding?: boolean;
  renderOption?: (option: { value: T; label: string; disabled?: boolean }, index: number) => React.ReactNode;
  value: T;
  options: { value: T; label: string; disabled?: boolean; tone?: 'ok' | 'busy' | 'bad' }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const available = options.flatMap((o, i) => o.disabled ? [] : [i]);
  const selected = options.findIndex((o) => !o.disabled && o.value === value);
  const idx = selected === -1 ? (available[0] ?? 0) : selected;
  const onKey = (e: KeyboardEvent<HTMLElement>, index?: number) => {
    if (disabled || !available.length || e.altKey || e.metaKey || e.ctrlKey) return;
    const rtl = e.currentTarget.ownerDocument?.defaultView?.getComputedStyle(e.currentTarget).direction === 'rtl';
    const next = rtl ? 'ArrowLeft' : 'ArrowRight';
    const prev = rtl ? 'ArrowRight' : 'ArrowLeft';
    const active = index ?? refs.current.indexOf(e.target as HTMLButtonElement);
    const i = available.indexOf(active < 0 ? idx : active);
    const n = available.length;
    const key = e.key;
    const at = key === next || key === 'ArrowDown' ? (i + 1) % n
      : key === prev || key === 'ArrowUp' ? (i + n - 1) % n
      : key === 'Home' ? 0 : key === 'End' ? n - 1 : -1;
    if (at < 0) return;
    e.preventDefault();
    onChange(options[available[at]].value);
    const target = refs.current[available[at]] ?? e.currentTarget.parentElement?.children[available[at]];
    (target as HTMLElement)?.focus();
  };

  if (measured) return (
    <div ref={measured} data-ui="segments" data-sliding={sliding || undefined} className={className}
      role={tabs ? 'tablist' : 'group'} aria-label={label}>
      {options.map((o, i) => (
        <button type="button" key={String(o.value)} ref={node => { refs.current[i] = node }}
          className={value === o.value ? 'on' : ''} disabled={!!disabled || o.disabled}
          role={tabs ? 'tab' : undefined} aria-label={renderOption ? o.label : undefined}
          id={tabs?.id ? tabs.id + (tabs.panel ? '-' : '-tab-') + o.value : undefined}
          aria-controls={tabs?.panel ?? (tabs?.id ? tabs.id + '-panel-' + o.value : undefined)}
          aria-selected={tabs ? value === o.value : undefined}
          aria-pressed={tabs ? undefined : value === o.value}
          tabIndex={tabs ? i === idx ? 0 : -1 : undefined}
          onKeyDown={event => onKey(event, i)}
          onClick={() => { if (!disabled && !o.disabled) onChange(o.value) }}>
          {renderOption ? renderOption(o, i) : o.label}
        </button>
      ))}
    </div>
  );
  return (
    <div
      className={className ? `seg ${className}` : 'seg'} role="radiogroup" aria-label={label} onKeyDown={onKey}
      data-size={size === 'md' ? undefined : size} data-block={block ? '' : undefined}
    >
      <div className="seg-track" style={{ '--n': options.length, '--i': idx } as CSSProperties}>
        <span className="seg-thumb" aria-hidden="true" data-tone={options[idx]?.tone} />
        {options.map((o, i) => (
          <button
            key={String(o.value)} disabled={disabled || o.disabled}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            className="seg-opt"
            aria-checked={o.value === value}
            tabIndex={i === idx ? 0 : -1}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
