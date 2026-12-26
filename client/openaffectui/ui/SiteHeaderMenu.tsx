import * as React from 'react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from '../layer';
import { Menu, X } from '../icons';
import { Button } from './Button';

export function SiteHeaderMenu({ children, brand }: { children: ReactNode; brand?: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLSpanElement>(null);
  const closeButton = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    closeButton.current?.querySelector('button')?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    const onWide = () => { if (window.matchMedia('(min-width: 809px)').matches) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onWide);
    return () => {
      root.style.overflow = before;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onWide);
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.querySelector('button')?.focus();
  }

  const drawer = (
    <div className="lp-drawer" data-open={open || undefined} inert={!open || undefined}>
      <div className="lp-drawer-scrim" onClick={close} />
      <div id={id} className="lp-drawer-panel" role="dialog" aria-modal="true" aria-label="منو" onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
      }}>
        <div className="lp-drawer-top">
          {brand ? <div className="lp-drawer-brand">{brand}</div> : <span />}
          <span ref={closeButton}><Button variant="ghost" aria-label="بستن منو" onClick={close}><X size={24} aria-hidden="true" /></Button></span>
        </div>
        <div className="lp-drawer-body">{children}</div>
      </div>
    </div>
  );

  return (
    <div className="lp-header-menu">
      <span className="lp-header-menu-trigger" ref={trigger}>
        <Button variant="ghost" aria-label="باز کردن منو" aria-expanded={open} aria-controls={id} onClick={() => setOpen(true)}>
          <Menu size={24} aria-hidden="true" />
        </Button>
      </span>
      <div className="lp-header-menu-panel">{children}</div>
      {mounted ? createPortal(drawer, document.body) : null}
    </div>
  );
}
