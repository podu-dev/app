import Link from 'next/link';
import s from './tabs.module.css';

export type TabItem = { key: string; label: string; href: string; count?: number; countLabel?: string };

/**
 * Link tabs: a filter or a view kept in the URL. The current one has aria-current="page"; each tab is a
 * 44 px target. On phones the tabs share the row; with `scroll` (many tabs) they keep their width and the row scrolls
 * sideways in its own box. A count is spoken with `countLabel` ("3 requests").
 */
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
