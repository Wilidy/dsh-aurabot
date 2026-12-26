import * as React from 'react';
import type { ReactNode } from 'react';

export function Surface({ as: Tag = 'div', className, tone, children, ...props }: {
  as?: 'div' | 'section' | 'article';
  className?: string;
  tone?: 'accent';
  children?: ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  const cls = ['surface', tone ? `surface-${tone}` : '', className ?? ''].filter(Boolean).join(' ');
  return <Tag className={cls} {...props}>{children}</Tag>;
}
