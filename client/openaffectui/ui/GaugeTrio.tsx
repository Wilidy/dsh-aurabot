import * as React from 'react';
import type { ReactNode } from 'react';
import { Gauge, type GaugeProps } from './Gauge';
import { levelTone } from './v3';
import { cx } from './yv';

export type GaugeTrioItem = Omit<GaugeProps, 'size' | 'className' | 'label'> & {
  id: string;
  name: string;
  word: string;
  onClick?: () => void;
};

export function GaugeTrio({ gauges, children, className }: {
  gauges: GaugeTrioItem[];
  children?: ReactNode;
  className?: string;
}) {
  const items = gauges.slice(0, 3);
  return (
    <div className={cx('v3', 'v3-card', 'v3-trio', className)}>
      <div className="v3-trio-row" style={{ gridTemplateColumns: `repeat(${Math.max(1, items.length)}, minmax(0, 1fr))` }}>
        {items.map(({ id, name, word, onClick, ...g }) => (
          <button key={id} type="button" className="v3-trio-g" onClick={onClick} disabled={!onClick}>
            <Gauge {...g} size="sm" label={name} />
            <span className="v3-trio-n">{name}</span>
            <span className="v3-trio-w" data-tone={g.value == null ? 'neutral' : levelTone(g.level, g.late)}>{word}</span>
          </button>
        ))}
      </div>
      {children ? <div className="v3-trio-rows">{children}</div> : null}
    </div>
  );
}
