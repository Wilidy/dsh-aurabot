import * as React from 'react';
import type { ReactNode } from 'react';
import { cx } from './yv';

export type BottomNavItem = { key: string; label: string; icon: ReactNode; badge?: boolean; href?: string };

export function BottomNav({ items, selected, onSelect, label = 'منو', fixed = true, phoneOnly = true, className }: {
  items: BottomNavItem[];
  selected: string;
  onSelect?: (key: string) => void;
  label?: string;
  fixed?: boolean;
  phoneOnly?: boolean;
  className?: string;
}) {
  return (
    <nav className={cx('yv', 'yv-nav', className)} aria-label={label} data-fixed={fixed || undefined} data-phone-only={phoneOnly || undefined}>
      {items.map((it) => {
        const inner = (
          <>
            <span className="yv-nav-pill">
              <span aria-hidden="true" style={{ display: 'inline-grid' }}>{it.icon}</span>
              {it.badge ? <i className="yv-nav-badge" aria-hidden="true" /> : null}
            </span>
            <span>{it.label}</span>
          </>
        );
        const cur = it.key === selected ? ('page' as const) : undefined;
        return it.href ? (
          <a key={it.key} className="yv-nav-item" href={it.href} aria-current={cur} onClick={onSelect ? () => onSelect(it.key) : undefined}>{inner}</a>
        ) : (
          <button key={it.key} type="button" className="yv-nav-item" aria-current={cur} onClick={() => onSelect?.(it.key)}>{inner}</button>
        );
      })}
    </nav>
  );
}
