import * as React from 'react';
import type { AnchorHTMLAttributes, ElementType } from 'react';
import { Bell } from '../icons';
import { faNum } from './digits';

export function BellButton({ count = 0, label = 'خبرها', as: Tag = 'a', className, ...rest }: {
  count?: number;
  label?: string;
  as?: ElementType;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const n = Math.max(0, Math.floor(count));
  return (
    <Tag className={['bell', className ?? ''].filter(Boolean).join(' ')} aria-label={n ? `${label}، ${faNum(n)} تازه` : label} {...rest}>
      <Bell size={18} aria-hidden="true" />
      {n ? <span className="bell-badge" aria-hidden="true">{n > 99 ? '+۹۹' : faNum(n)}</span> : null}
    </Tag>
  );
}
