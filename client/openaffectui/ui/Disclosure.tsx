import * as React from 'react';
import { useId, type ReactNode } from 'react';

export function Disclosure({ title, hint, open, onOpenChange, children, className, inline, panelRef }: {
  title: ReactNode;
  hint?: ReactNode;
  open: boolean;
  onOpenChange: (v: boolean, button: HTMLButtonElement) => void;
  inline?: boolean;
  panelRef?: React.Ref<HTMLDivElement>;
  children?: ReactNode;
  className?: string;
}) {
  const uid = useId();
  const trigger = (
    <button type="button" className={inline ? 'ab-disclosure-toggle' : 'acc-btn'} id={`${uid}-b`}
      aria-expanded={open} aria-controls={`${uid}-p`} onClick={event => onOpenChange(!open, event.currentTarget)}>
      {inline ? title : <span>{title}{hint ? <span className="disc-hint">{hint}</span> : null}</span>}
      <svg className="acc-chev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M4 6.2 8 10l4-3.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )
  const panel = (
    <div className={inline ? 'ab-disclosure-body' : 'acc-panel'} id={`${uid}-p`} ref={panelRef}
      aria-hidden={!open} role="region" aria-labelledby={`${uid}-b`} inert={!open}>
      <div className="acc-clip">{inline ? children : <div className="acc-body">{children}</div>}</div>
    </div>
  )
  if (inline) return <div className={'ab-disclosure ' + (className || '')}
    data-ui="disclosure" data-expanded={open || undefined}>{trigger}{panel}</div>
  return (
    <div className={className ? `acc ${className}` : 'acc'}>
      <div className="acc-item" data-open={open || undefined}>
        <h3 className="acc-h">{trigger}</h3>
        {panel}
      </div>
    </div>
  );
}
