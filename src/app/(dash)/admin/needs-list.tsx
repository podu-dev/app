import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Icon } from '@/components/ui/icon';
import type { NeedsItem } from '@/lib/admin/overview';
import s from './ops.module.css';

export function NeedsList({ items, empty }: { items: readonly NeedsItem[]; empty: React.ReactNode }) {
  if (items.length === 0) return <>{empty}</>;
  return (
    <div className={s.panel}>
      <ul className={s.list}>
        {items.map((i) => (
          <li key={i.key} className={`${s.need} ${i.tone === 'bad' ? s.needBad : ''}`}>
            <span className={s.needIcon} aria-hidden="true">
              <Icon name="alert" small />
            </span>
            <span className={s.needText}>
              <span className={s.needTitle}>
                <span className="sr-only">{i.tone === 'bad' ? 'Urgent: ' : 'To do: '}</span>
                {i.title}
              </span>
              {i.detail && <span className={s.detail}>{i.detail}</span>}
            </span>
            {i.href && (
              <Link href={i.href} className={`${btn.secondary} ${btn.sm} ${s.needGo}`}>
                <span className={s.needGoText}>{i.linkLabel ?? 'Open'}</span>
                <Icon name="chevronRight" small className={s.needGoIcon} />
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
