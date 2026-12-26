import * as React from 'react';
import type { ElementType } from 'react';

export function LinkChips({ items, label, as: Tag = 'a', className }: {
  items: { label: string; href: string; note?: string; external?: boolean }[];
  label?: string;
  as?: ElementType;
  className?: string;
}) {
  return (
    <ul className={className ? `lchips ${className}` : 'lchips'} aria-label={label}>
      {items.map((it) => (
        <li key={it.href}>
          <Tag href={it.href} {...(it.external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}>{it.label}{it.note ? <small>{it.note}</small> : null}</Tag>
        </li>
      ))}
    </ul>
  );
}
