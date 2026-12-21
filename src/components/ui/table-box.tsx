import Link from 'next/link';
import { CardLabels } from './card-labels';
import { Icon } from './icon';
import s from './table-box.module.css';

type BoxProps = {
  label: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
};

export function TableBox({ label, children, footer }: BoxProps) {
  return (
    <div className={s.box}>
      <div className={s.scroll} role="region" aria-label={label} tabIndex={0}>
        {children}
        <CardLabels />
      </div>
      {footer}
    </div>
  );
}

export const tableCell = { r: s.r, wrap: s.wrap };

export type SortDirection = 'ascending' | 'descending';

type SortProps = {
  label: string;
  direction?: SortDirection;
  href?: string;
  onSort?: () => void;
  className?: string;
};

export function SortHeader({ label, direction, href, onSort, className }: SortProps) {
  const icon = (
    <span className={s.sortIcon}>
      <Icon name={direction === 'descending' ? 'sortDown' : 'sortUp'} small />
    </span>
  );
  const cls = [s.sortable, direction && s.sorted, className].filter(Boolean).join(' ');
  return (
    <th scope="col" aria-sort={direction} className={cls}>
      {href !== undefined ? (
        <Link href={href} className={s.sort} scroll={false}>
          {label}
          {icon}
        </Link>
      ) : (
        <button type="button" className={s.sort} onClick={onSort}>
          {label}
          {icon}
        </button>
      )}
    </th>
  );
}

type PagerProps = {
  from: number;
  to: number;
  total: number;
  prevHref?: string;
  nextHref?: string;
  onPrev?: () => void;
  onNext?: () => void;
};

function PageButton({ dir, href, onClick }: { dir: 'prev' | 'next'; href?: string; onClick?: () => void }) {
  const name = dir === 'prev' ? 'Previous page' : 'Next page';
  const icon = <Icon name={dir === 'prev' ? 'chevronLeft' : 'chevronRight'} small />;
  if (href !== undefined)
    return (
      <Link href={href} className={s.pageBtn} aria-label={name} rel={dir}>
        {icon}
      </Link>
    );
  return (
    <button type="button" className={s.pageBtn} aria-label={name} onClick={onClick} disabled={!onClick}>
      {icon}
    </button>
  );
}

export function Pager({ from, to, total, prevHref, nextHref, onPrev, onNext }: PagerProps) {
  const range = total === 0 ? 'Nothing to show' : `${from}–${to} of ${total}`;
  return (
    <nav className={s.pager} aria-label="Pages">
      <span className={s.range}>{range}</span>
      <span className={s.pages}>
        <PageButton dir="prev" href={prevHref} onClick={onPrev} />
        <PageButton dir="next" href={nextHref} onClick={onNext} />
      </span>
    </nav>
  );
}
