import * as React from 'react';
import type { CSSProperties, ElementType, ReactNode } from 'react';

export function TileLink({ icon, title, caption, href = '#', as: Tag = 'a', hue, className }: {
  icon?: ReactNode;
  title: string;
  caption?: ReactNode;
  href?: string;
  as?: ElementType;
  hue?: number;
  className?: string;
}) {
  return (
    <Tag href={href} className={className ? `tile ${className}` : 'tile'} style={hue != null ? ({ '--h': hue } as CSSProperties) : undefined}>
      {icon ? <span className="tile-ic" aria-hidden="true">{icon}</span> : null}
      <span className="tile-t">{title}</span>
      {caption ? <span className="tile-c">{caption}</span> : null}
    </Tag>
  );
}
