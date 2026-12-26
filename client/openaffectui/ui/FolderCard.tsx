import * as React from 'react';
import type { CSSProperties, ElementType, ReactNode } from 'react';
import { Camera, Check, Film } from '../icons';
import { Chip } from './Chip';
import { faNum } from './digits';

export function FolderCard({ title, cover, hue = 210, count, videos, tags = [], more, selected, small, onClick, disabled, hint, as: Tag, className }: {
  title: string;
  cover?: string | null;
  hue?: number;
  count: number;
  videos?: boolean;
  tags?: string[];
  more?: number;
  selected?: boolean;
  small?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  hint?: ReactNode;
  as?: ElementType;
  className?: string;
}) {
  const Root: ElementType = Tag ?? (onClick ? 'button' : 'div');
  const props = onClick
    ? { type: Root === 'button' ? 'button' : undefined, onClick, disabled, 'aria-pressed': selected === undefined ? undefined : selected }
    : {};
  return (
    <Root className={['fcard', className ?? ''].filter(Boolean).join(' ')} data-small={small || undefined} data-selected={selected || undefined} data-action={onClick ? '' : undefined} {...props}>
      <span className="fcard-cover" style={{ '--h': hue } as CSSProperties}>
        {cover ? <img src={cover} alt="" loading="lazy" /> : videos ? <Film size={26} aria-hidden="true" /> : <Camera size={26} aria-hidden="true" />}
        <span className="fcard-n">{faNum(count)}</span>
        {selected ? <span className="fcard-on" aria-hidden="true"><Check size={16} /></span> : null}
      </span>
      <span className="fcard-body">
        <strong className="fcard-t">{title}</strong>
        {tags.length || more ? (
          <span className="fcard-tags">
            {tags.map((t) => <Chip key={t}>{t}</Chip>)}
            {more ? <Chip tone="quiet">+{faNum(more)}</Chip> : null}
          </span>
        ) : null}
        {hint ? <span className="fcard-hint">{hint}</span> : null}
      </span>
    </Root>
  );
}
