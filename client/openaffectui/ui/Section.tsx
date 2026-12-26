import * as React from 'react';
import type { ReactNode } from 'react';

export function Section({ title, aside, hint, art, id, children }: { title: string; aside?: ReactNode; hint?: ReactNode; art?: ReactNode; id?: string; children?: ReactNode }) {
  return (
    <section id={id} className={art ? 'section has-art' : 'section'}>
      <div className="section-head">
        <h2>{title}</h2>
        {art ? <div className="section-art" aria-hidden="true">{art}</div> : null}
        {aside ? <div className="section-aside">{aside}</div> : null}
        {art && hint ? <p className="section-hint">{hint}</p> : null}
      </div>
      {hint && !art ? <p className="section-hint">{hint}</p> : null}
      {children}
    </section>
  );
}
