import * as React from 'react';
import { X } from '../icons';

export function FilterChip({ children, onRemove, removeLabel = 'برداشتن فیلتر' }: { children: string; onRemove: () => void; removeLabel?: string }) {
  return (
    <button type="button" className="fchip" onClick={onRemove} aria-label={`${removeLabel}: ${children}`}>
      {children}
      <X size={13} strokeWidth={2.2} aria-hidden="true" />
    </button>
  );
}
