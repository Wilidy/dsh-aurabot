import * as React from 'react';
import type { CSSProperties, ElementType, ReactNode } from 'react';
import { BadgeCheck, Camera, Star } from '../icons';
import { StatusDot } from './StatusDot';
import { Avatar } from './Avatar';
import { Chip } from './Chip';
import { faNum } from './digits';

export function ProfileCard({
  name, role, hue = 210, avatar, rating, jobs, verified, available, availableLabel = 'الان آزاده', gallery = [], tags = [], href = '#', as: Tag = 'a', action, price,
}: {
  name: string;
  role: string;
  hue?: number;
  avatar?: string;
  rating?: number;
  jobs?: number;
  verified?: boolean;
  available?: boolean;
  availableLabel?: string;
  gallery?: { hue: number; src?: string }[];
  tags?: string[];
  href?: string;
  as?: ElementType;
  action?: ReactNode;
  price?: ReactNode;
}) {
  return (
    <Tag href={href} className="pfc">
      <div className="pfc-top">
        <div className="pfc-gal" aria-hidden="true">
          {gallery.slice(0, 3).map((g, i) => (
            <span key={i} className="pfc-tile" style={{ '--h': g.hue } as CSSProperties}>
              {g.src ? <img src={g.src} alt="" loading="lazy" /> : <Camera size={18} />}
            </span>
          ))}
        </div>
        {available ? <Chip tone="ok" className="pfc-avail" icon={<StatusDot tone="ok" />}>{availableLabel}</Chip> : null}
      </div>
      <div className="pfc-head">
        <Avatar name={name} hue={hue} size={46} src={avatar} />
        <div className="pfc-who">
          <h3 className="pfc-name">{name}{verified ? <BadgeCheck size={17} className="pfc-ok" aria-label="تأیید شده" /> : null}</h3>
          <span className="pfc-role">{role}</span>
        </div>
      </div>
      <div className="pfc-stats">
        {rating != null ? <span><Star size={15} fill="currentColor" aria-hidden="true" />{faNum(rating)}</span> : null}
        {jobs != null ? <span>{faNum(jobs)} کار انجام‌شده</span> : null}
      </div>
      {price ? <div className="pfc-price">{price}</div> : null}
      {tags.length ? <div className="pfc-tags">{tags.map((t) => <Chip key={t}>{t}</Chip>)}</div> : null}
      {action ? <span className="pfc-go">{action}</span> : null}
    </Tag>
  );
}
