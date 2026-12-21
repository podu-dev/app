import Link from 'next/link';
import { CardLabels } from './card-labels';
import { Icon } from './icon';
import s from './table-box.module.css';

type BoxProps = {
  /** Names the scroll region ("Pods"): keyboard users can focus it and scroll sideways with the arrow keys. */
  label: string;
  children: React.ReactNode;
  /** A pager or a note under the table. */
  footer?: React.ReactNode;
};

/**
 * A table in a panel. From 640 px the table scrolls sideways inside the box when it is too wide, never the page; on
 * phones each row is a card, its cells stacked with their column names (CardLabels). Style hooks for cells: className "r" (right-aligned) and "wrap" (wraps text) from `tableCell`.
 */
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

/** Cell classes for tables inside a TableBox: `className={tableCell.r}` right-aligns, `tableCell.wrap` wraps. */
export const tableCell = { r: s.r, wrap: s.wrap };

export type SortDirection = 'ascending' | 'descending';

type SortProps = {
  label: string;
  /** This column's current sort, or undefined when the table is sorted by another column. */
  direction?: SortDirection;
  /** Sort with a link (server-side sort in the URL)… */
  href?: string;
  /** …or with a button (client-side). */
  onSort?: () => void;
  className?: string;
};

/**
 * A sortable column header. aria-sort sits on the sorted column only, as ARIA advises; the
 * control inside is a link or a button whose name is the column, so the header reads "Name, sorted ascending".
 */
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
  /** First and last row shown (1-based) and the total, e.g. 1, 25, 120 → "1–25 of 120". */
  from: number;
  to: number;
  total: number;
  /** Links (server-side paging) or handlers; leave both unset on the first/last page to disable that button. */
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

/** The pager under a table: the range in words, then previous/next. */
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
