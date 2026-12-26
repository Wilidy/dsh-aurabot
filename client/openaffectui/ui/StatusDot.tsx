import * as React from 'react';
export type Tone = 'ok' | 'busy' | 'warn' | 'bad' | 'info' | 'quiet';

export function StatusDot({ tone }: { tone: Tone }) {
  return <span className={tone === 'quiet' ? 'dot' : `dot dot-${tone}`} aria-hidden="true" />;
}
