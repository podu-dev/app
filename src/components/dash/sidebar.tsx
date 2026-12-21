'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/ui/icon';
import { Wordmark } from '@/components/wordmark';
import type { DashCounts } from '@/lib/dash/counts';
import { AccountMenu } from './account-menu';
import { SideToggle } from './side-toggle';
import { ADMIN_GROUPS, adminCount, CLAIM_NAV, isCurrent, USER_NAV, type DashViewer } from './nav';
import { NavLink } from './nav-link';
import s from './dash.module.css';

type Props = {
  viewer: DashViewer;
  /** null when the count query failed: the labels show without numbers and the meter is left out. */
  counts: DashCounts | null;
  guidesUrl: string;
  signOutAction: () => void | Promise<void>;
};

/** At most this many slots in the "Pods used" meter; a larger personal limit draws one continuous bar. */
const MAX_SLOTS = 30;

/** "Pods used": one slot per pod the user may have, the used ones in pea. */
function PodsUsed({ used, limit }: { used: number; limit: number }) {
  const left = Math.max(0, limit - used);
  const slots = limit > 0 && limit <= MAX_SLOTS;
  return (
    <div className={s.used}>
      <p className={s.usedHead}>
        <span>Pods used</span>
        <span className={s.usedNum}>
          {used} / {limit}
        </span>
      </p>
      {slots ? (
        <span className={s.slots} style={{ gridTemplateColumns: `repeat(${limit}, minmax(0, 1fr))` }} aria-hidden="true">
          {Array.from({ length: limit }, (_, i) => (
            <span key={i} className={i < used ? `${s.slot} ${s.slotOn}` : s.slot} />
          ))}
        </span>
      ) : (
        <span className={s.usedBar} aria-hidden="true">
          <span style={{ width: `${limit > 0 ? Math.min(100, (used / limit) * 100) : 100}%` }} />
        </span>
      )}
      <p className={s.usedLeft}>{left === 0 ? 'No more pods left to claim' : `${left} more you can claim`}</p>
    </div>
  );
}

/**
 * The sidebar for everyone, on the dark night ground: the wordmark and the collapse button, the green Claim a pod
 * button, My Pods (count), Requests (open count) and Account, the "Pods used" meter, the Admin and Site groups for
 * admins only, and at the foot Host guides and the account button with its menu (Sign out). Collapsed on wide screens
 * it keeps the icons (side-toggle.tsx). On phones the same sidebar is a dark band at the top: wordmark, account button
 * and Claim a pod, with every section in one row that scrolls sideways.
 */
export function Sidebar({ viewer, counts, guidesUrl, signOutAction }: Props) {
  const pathname = usePathname() ?? '';
  const userCount = (href: string): { count?: number; unit?: string } => {
    if (!counts) return {};
    if (href === '/pods') return { count: counts.pods, unit: counts.pods === 1 ? 'pod' : 'pods' };
    if (href === '/requests' && counts.openRequests > 0) return { count: counts.openRequests, unit: 'open' };
    return {};
  };
  const claimHere = isCurrent(pathname, CLAIM_NAV);
  return (
    <aside className={s.side} aria-label="Sidebar">
      <div className={s.sideBrand}>
        <Link href="/pods" aria-label="Podu, go to My Pods" className={s.logo}>
          <Wordmark tone="paper" width={80} className={s.logoFull} />
          <svg viewBox="-6 34 76 112" width={25} height={37} aria-hidden="true" className={s.logoMini}>
            <g fill="none" stroke="#F6F8F4" strokeWidth={14} strokeLinecap="round">
              <circle cx="32" cy="72" r="25" />
              <path d="M7 47V137" />
            </g>
            <circle cx="32" cy="72" r="9" fill="#34C46A" />
          </svg>
        </Link>
        <SideToggle />
      </div>
      <Link href={CLAIM_NAV.href} className={s.claim} aria-current={claimHere ? 'page' : undefined} data-tip={CLAIM_NAV.label}>
        <Icon name="plus" />
        <span className={s.navLabel}>{CLAIM_NAV.label}</span>
      </Link>
      <nav aria-label="Dashboard" className={s.sideNav}>
        <ul className={s.sideList}>
          {USER_NAV.map((i) => (
            <li key={i.href}>
              <NavLink item={i} current={isCurrent(pathname, i)} className={s.navItem} {...userCount(i.href)} />
            </li>
          ))}
        </ul>
        {counts && <PodsUsed used={counts.pods} limit={counts.limit} />}
        {viewer.admin &&
          ADMIN_GROUPS.map((g) => (
            <div key={g.id} className={s.sideSection}>
              <p id={`side-${g.id}`} className={s.sideGroup}>
                {g.label}
              </p>
              <ul className={s.sideList} aria-labelledby={`side-${g.id}`}>
                {g.items.map((i) => (
                  <li key={i.href}>
                    <NavLink item={i} current={isCurrent(pathname, i)} className={s.navItem} {...adminCount(i.href, counts)} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
      </nav>
      <div className={s.sideFoot}>
        <a href={guidesUrl} target="_blank" rel="noopener noreferrer" className={`${s.navItem} ${s.guides}`} data-tip="Host guides">
          <Icon name="book" />
          <span className={s.navLabel}>Host guides</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        <AccountMenu viewer={viewer} guidesUrl={guidesUrl} signOutAction={signOutAction} />
      </div>
    </aside>
  );
}
