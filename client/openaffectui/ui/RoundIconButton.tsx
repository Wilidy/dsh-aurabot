import * as React from 'react';
import type { ReactNode } from 'react';
import { cx } from './yv';

export function RoundIconButton({ icon, label, onClick, href, badge = false, className }: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  href?: string;
  badge?: boolean;
  className?: string;
}) {
  const inner = (
    <>
      <span aria-hidden="true" style={{ display: 'inline-grid' }}>{icon}</span>
      {badge ? <i className="yv-iconbtn-badge" aria-hidden="true" /> : null}
    </>
  );
  if (href) return <a className={cx('yv', 'yv-iconbtn', className)} href={href} aria-label={label}>{inner}</a>;
  return <button type="button" className={cx('yv', 'yv-iconbtn', className)} onClick={onClick} aria-label={label}>{inner}</button>;
}
