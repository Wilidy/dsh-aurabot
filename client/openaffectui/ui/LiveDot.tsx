import * as React from 'react';
import type { CSSProperties } from 'react';
import { cx, type TintArea } from './yv';

export function LiveDot({ tone = 'calm', pulse = true, size = 8, className }: {
  tone?: TintArea;
  pulse?: boolean;
  size?: number;
  className?: string;
}) {
  const style = { '--yv-dot': `${size}px` } as CSSProperties;
  return <span className={cx('yv', 'yv-live', className)} data-area={tone} data-pulse={pulse} style={style} aria-hidden="true" />;
}
