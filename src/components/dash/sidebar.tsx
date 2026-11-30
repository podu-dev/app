'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/ui/icon';
import { Wordmark } from '@/components/wordmark';
import type { DashCounts } from '@/lib/dash/counts';
import { AccountMenu } from './account-menu';
import { ADMIN_NAV, adminCount, isCurrent, USER_NAV, type DashViewer } from './nav';
import { NavLink } from './nav-link';
import s from './dash.module.css';

type Props = {
  viewer: DashViewer;
  counts: DashCounts | null;
  guidesUrl: string;
  signOutAction: () => void | Promise<void>;
};

export function Sidebar({ viewer, counts, guidesUrl, signOutAction }: Props) {
  const pathname = usePathname() ?? '';
  const userCount = (href: string): { count?: number; unit?: string } => {
    if (!counts) return {};
    if (href === '/pods') return { count: counts.pods, unit: counts.pods === 1 ? 'pod' : 'pods' };
    if (href === '/requests' && counts.openRequests > 0) return { count: counts.openRequests, unit: 'open' };
    return {};
  };
  return (
    <aside className={s.side} aria-label="Sidebar">
      <div className={s.sideBrand}>
        <Link href="/pods" aria-label="Podu, go to My Pods" className={s.logo}>
          <Wordmark tone="ink" width={76} />
        </Link>
      </div>
      <nav aria-label="Dashboard" className={s.sideNav}>
        <ul className={s.sideList}>
          {USER_NAV.map((i) => (
            <li key={i.href}>
              <NavLink item={i} current={isCurrent(pathname, i)} className={s.navItem} {...userCount(i.href)} />
            </li>
          ))}
        </ul>
        {viewer.admin && (
          <>
            <p id="side-admin" className={s.sideGroup}>
              Admin
            </p>
            <ul className={s.sideList} aria-labelledby="side-admin">
              {ADMIN_NAV.map((i) => (
                <li key={i.href}>
                  <NavLink item={i} current={isCurrent(pathname, i)} className={s.navItem} {...adminCount(i.href, counts)} />
                </li>
              ))}
            </ul>
          </>
        )}
      </nav>
      <div className={s.sideFoot}>
        <a href={guidesUrl} target="_blank" rel="noopener noreferrer" className={s.navItem}>
          <Icon name="book" />
          <span className={s.navLabel}>Host guides</span>
          <Icon name="external" small />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <AccountMenu viewer={viewer} guidesUrl={guidesUrl} signOutAction={signOutAction} variant="side" />
      </div>
    </aside>
  );
}
