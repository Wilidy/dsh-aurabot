import * as React from 'react';
import type { ElementType, ReactNode } from 'react';
import { LinkButton } from './LinkButton';
import { SiteHeaderMenu } from './SiteHeaderMenu';

export function SiteHeader({ brand, links, cta, actions, pinnedActions, mobileMenu, as: Link = 'a' }: {
  brand: ReactNode;
  as?: ElementType;
  links: { label: string; href: string }[];
  cta?: { label: string; href: string };
  actions?: ReactNode;
  pinnedActions?: ReactNode;
  mobileMenu?: boolean;
}) {
  const nav = (
    <nav className="lp-nav" aria-label="منوی اصلی">
      {links.map((l) => <Link key={l.href + l.label} href={l.href} className="lp-nav-a">{l.label}</Link>)}
    </nav>
  );
  const primary = cta ? <LinkButton as={Link} variant="primary" href={cta.href} className="lp-header-cta">{cta.label}</LinkButton> : null;
  return (
    <header className="lp-header">
      <div className="lp-header-in">
        <div className="lp-brand">{brand}</div>
        {mobileMenu ? (
          <SiteHeaderMenu brand={brand}>
            {nav}
            <div className="lp-header-actions">{actions}{primary}</div>
          </SiteHeaderMenu>
        ) : <>{nav}{actions}{primary}</>}
        {pinnedActions && <div className="lp-header-actions lp-header-pinned">{pinnedActions}</div>}
      </div>
    </header>
  );
}
