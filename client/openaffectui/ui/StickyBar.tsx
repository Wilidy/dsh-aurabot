import * as React from 'react';
import type { ReactNode } from 'react';

export function StickyBar({ children, className, always }: { children?: ReactNode; className?: string; always?: boolean }) {
  return <div className={['sticky-bar', className ?? ''].filter(Boolean).join(' ')} data-always={always || undefined}>{children}</div>;
}
