import * as React from 'react';
import type { ElementType } from 'react';

export function Breadcrumb({ items, label = 'مسیر صفحه', as: Tag = 'a', className }: {
  items: { label: string; href?: string }[];
  label?: string;
  as?: ElementType;
  className?: string;
}) {
  return (
    <nav className={className ? `crumbs ${className}` : 'crumbs'} aria-label={label}>
      <ol>
        {items.map((it, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${i}-${it.label}`}>
              {last || !it.href ? <span aria-current={last ? 'page' : undefined}>{it.label}</span> : <Tag href={it.href}>{it.label}</Tag>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
