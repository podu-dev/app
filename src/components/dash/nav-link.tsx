import Link from 'next/link';
import { Icon } from '@/components/ui/icon';
import type { NavItem } from './nav';
import s from './dash.module.css';

type Props = {
  item: NavItem;
  current: boolean;
  /** The number beside the label; hidden when undefined. Spoken as "(3 pods)" via `unit`. */
  count?: number;
  unit?: string;
  /** Danger colour for the count (open reports). */
  hot?: boolean;
  className: string;
};

/** A sidebar or section-strip link: icon, label, a quiet count; aria-current on the current section. */
export function NavLink({ item, current, count, unit = 'open', hot, className }: Props) {
  return (
    <Link href={item.href} className={className} aria-current={current ? 'page' : undefined} data-tip={item.label}>
      <Icon name={item.icon} />
      <span className={s.navLabel}>{item.label}</span>
      {count !== undefined && (
        <>
          <span className={hot ? `${s.count} ${s.hot}` : s.count} aria-hidden="true">
            {count}
          </span>
          <span className="sr-only">
            {' '}
            ({count} {unit})
          </span>
        </>
      )}
    </Link>
  );
}
