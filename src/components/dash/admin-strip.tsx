'use client';

import { usePathname } from 'next/navigation';
import type { DashCounts } from '@/lib/dash/counts';
import { ADMIN_NAV, adminCount, isCurrent, isWithin } from './nav';
import { NavLink } from './nav-link';
import s from './dash.module.css';

export function AdminStrip({ counts }: { counts: DashCounts | null }) {
  const pathname = usePathname() ?? '';
  if (!isWithin(pathname, '/admin')) return null;
  return (
    <nav aria-label="Admin sections" className={s.strip}>
      <ul className={s.stripList}>
        {ADMIN_NAV.map((i) => (
          <li key={i.href}>
            <NavLink item={i} current={isCurrent(pathname, i)} className={s.stripItem} {...adminCount(i.href, counts)} />
          </li>
        ))}
      </ul>
    </nav>
  );
}
