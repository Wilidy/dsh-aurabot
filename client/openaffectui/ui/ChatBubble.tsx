import * as React from 'react';
import type { ReactNode } from 'react';

export function ChatBubble({ mine = false, label, time, children, className, as: Tag = 'div', ...props }: {
  as?: 'div' | 'article';
  mine?: boolean;
  label?: ReactNode;
  time?: ReactNode;
  children: ReactNode;
  className?: string;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <Tag className={className ? `chb ${className}` : 'chb'} data-mine={mine ? '' : undefined} {...props}>
      <div className="chb-box">
        {label ? <span className="chb-label">{label}</span> : null}
        <div className="chb-text">{children}</div>
      </div>
      {time ? <span className="chb-time">{time}</span> : null}
    </Tag>
  );
}

export function ChatSystemLine({ children }: { children: ReactNode }) {
  return <p className="chb-sys">{children}</p>;
}
