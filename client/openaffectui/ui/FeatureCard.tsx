import * as React from 'react';
import type { ReactNode } from 'react';

export function FeatureCard({ icon, title, text }: { icon?: ReactNode; title: string; text: string }) {
  return (
    <article className="lp-card">
      {icon ? <span className="lp-card-icon" aria-hidden="true">{icon}</span> : null}
      <h3 className="lp-card-title">{title}</h3>
      <p className="lp-card-text">{text}</p>
    </article>
  );
}

export function FeatureGrid({ children }: { children?: ReactNode }) {
  return <div className="lp-grid">{children}</div>;
}
