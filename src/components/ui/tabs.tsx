import Link from 'next/link';
import s from './tabs.module.css';

export type TabItem = { key: string; label: string; href: string; count?: number; countLabel?: string };

export function Tabs({ items, current, label, scroll }: { items: readonly TabItem[]; current: string; label: string; scroll?: boolean }) {
  return (
    <nav className={scroll ? `${s.tabs} ${s.scroll}` : s.tabs} aria-label={label}>
      {items.map((t) => (
        <Link key={t.key} href={t.href} className={s.tab} aria-current={t.key === current ? 'page' : undefined} scroll={false}>
          {t.label}
          {t.count !== undefined && (
            <span className={s.count}>
              {t.count}
              {t.countLabel && <span className="sr-only"> {t.countLabel}</span>}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
