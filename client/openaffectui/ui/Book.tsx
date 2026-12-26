import * as React from 'react';
import type { CSSProperties } from 'react';
import { Headphones } from '../icons';

export function Book({ src, alt = '', tint, priority, className }: {
  src: string;
  alt?: string;
  tint?: string;
  priority?: boolean;
  className?: string;
}) {
  return (
    <span
      className={className ? `book ${className}` : 'book'}
      style={{ '--book-img': `url("${src}")`, ...(tint ? { '--book-tint': tint } : {}) } as CSSProperties}
      aria-hidden={alt ? undefined : true}
    >
      <span className="book-back" />
      <span className="book-pages" />
      <span className="book-spine" />
      <span className="book-leaf">
        <span className="book-play"><Headphones size={14} /></span>
      </span>
      <span className="book-cover">
        <img
          src={src}
          alt={alt}
          width={320}
          height={480}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
        />
      </span>
    </span>
  );
}
