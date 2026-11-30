'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/ui/icon';
import { isCurrent, TAB_NAV } from './nav';
import s from './dash.module.css';

export function TabBar() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Dashboard tabs" className={s.tabBar}>
      {TAB_NAV.map((t) => (
        <Link key={t.href} href={t.href} className={s.tab} aria-current={isCurrent(pathname, t) ? 'page' : undefined}>
          <Icon name={t.icon} />
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
