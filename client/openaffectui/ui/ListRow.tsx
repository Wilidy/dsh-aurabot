import * as React from 'react';
import type { ReactNode } from 'react';
import { cx, type TintArea } from './yv';

export function ListRow({ title, caption, captionAbove = false, icon, area = 'neutral', trailing, href, onClick, className }: {
  title: string;
  caption?: string;
  captionAbove?: boolean;
  icon?: ReactNode;
  area?: TintArea;
  trailing?: ReactNode;
  href?: string;
  onClick?: () => void;
  className?: string;
}) {
  const cls = cx('yv', 'yv-row', className);
  const body = (
    <>
      {icon ? <span className="yv-row-ic" data-area={area} aria-hidden="true">{icon}</span> : null}
      <span className="yv-row-tx">
        {caption && captionAbove ? <span className="yv-cap">{caption}</span> : null}
        <span className="yv-head">{title}</span>
        {caption && !captionAbove ? <span className="yv-cap">{caption}</span> : null}
      </span>
      {trailing != null && trailing !== false ? <span className="yv-row-end">{trailing}</span> : null}
    </>
  );
  if (href) return <a className={cls} href={href}>{body}</a>;
  if (onClick) return <button type="button" className={cls} onClick={onClick}>{body}</button>;
  return <div className={cls}>{body}</div>;
}
