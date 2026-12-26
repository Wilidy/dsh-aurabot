import * as React from 'react';
import type { ReactNode } from 'react';
import type { LucideIcon } from '../icons';
import { Inbox, CircleAlert } from '../icons';
import { Button } from './Button';
import { ShimmerBlock } from './Shimmer';

export function Skeleton({ rows = 3, height = 64 }: { rows?: number; height?: number }) {
  return (
    <div className="skel-stack" aria-busy="true" aria-label="در حال بارگذاری">
      {Array.from({ length: rows }, (_, i) => <ShimmerBlock key={i} height={height} radius="var(--oa-radius-card)" style={{ flexShrink: 0 }} />)}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, hint, action, visual, className }: { icon?: LucideIcon; title: ReactNode; hint?: string; action?: ReactNode; visual?: ReactNode; className?: string }) {
  return (
    <div className={className ? 'empty ' + className : 'empty'}>
      <span className="empty-ic">{visual ?? <Icon size={22} strokeWidth={1.6} aria-hidden="true" />}</span>
      <div className="empty-title">{title}</div>
      {hint ? <p className="muted">{hint}</p> : null}
      {action}
    </div>
  );
}

export function Notice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="empty" role="alert">
      <span className="empty-ic bad"><CircleAlert size={22} strokeWidth={1.6} aria-hidden="true" /></span>
      <p className="empty-title">{message}</p>
      {onRetry ? <Button onClick={onRetry}>重试</Button> : null}
    </div>
  );
}

export function Callout({ children, action, role, tone }: { children: ReactNode; action?: ReactNode; role?: 'status' | 'note' | 'alert';  tone?: 'bad' }) {
  return (
    <div className="callout" role={role} data-tone={tone}>
      <p className="callout-t">{children}</p>
      {action ? <div className="callout-act">{action}</div> : null}
    </div>
  );
}
