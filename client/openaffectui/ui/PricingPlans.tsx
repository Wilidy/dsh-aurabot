import * as React from 'react';
import type { ReactNode } from 'react';
import { Check } from '../icons';
import { Button } from './Button';

export interface PricingPlan {
  id: string | number;
  name: string;
  price: ReactNode;
  note?: ReactNode;
  features: ReactNode[];
  current?: boolean;
  featured?: boolean;
  actionLabel?: string;
  actionIcon?: ReactNode;
  actionSoft?: boolean;
  onAction?: () => void;
  busy?: boolean;
}

export function PricingPlans({
  plans, disabled = false, currentLabel = 'طرح فعلی', className,
}: {
  plans: PricingPlan[];
  disabled?: boolean;
  currentLabel?: string;
  className?: string;
}) {
  return (
    <ul className={className ? `prc ${className}` : 'prc'}>
      {plans.map((p, i) => (
        <li key={p.id} className="prc-card" data-current={p.current || undefined} data-featured={p.featured || undefined} style={{ ['--i' as string]: i }}>
          <div className="prc-head">
            <b className="prc-name">{p.name}</b>
            {p.current ? <span className="prc-tag">{currentLabel}</span> : null}
          </div>
          <div className="prc-price">{p.price}</div>
          {p.note ? <small className="prc-note">{p.note}</small> : null}
          <ul className="prc-feat">
            {p.features.map((f, k) => <li key={k}><Check size={14} strokeWidth={2.2} aria-hidden="true" /><span>{f}</span></li>)}
          </ul>
          {p.actionLabel && p.onAction ? (
            <Button variant={p.actionSoft ? 'soft' : 'primary'} className="prc-btn" onClick={p.onAction} disabled={disabled || p.busy} aria-busy={p.busy || undefined}>
              {p.actionIcon}{p.actionLabel}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
