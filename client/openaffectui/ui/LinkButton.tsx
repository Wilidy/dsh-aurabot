import * as React from 'react';
import type { AnchorHTMLAttributes, ElementType } from 'react';

type Props = {
  variant?: 'primary' | 'soft';
  size?: 'md' | 'lg';
  as?: ElementType;
} & AnchorHTMLAttributes<HTMLAnchorElement>;

export function LinkButton({ variant = 'soft', size = 'md', as: Tag = 'a', className, ...rest }: Props) {
  const cls = ['btn', variant === 'primary' ? 'btn-primary' : '', size === 'lg' ? 'btn-lg' : '', className ?? ''].filter(Boolean).join(' ');
  return <Tag className={cls} {...rest} />;
}
