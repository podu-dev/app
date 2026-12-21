import Link from 'next/link';
import s from './rec-line.module.css';

type AddrProps = {
  name: string;
  /** Defaults to ".podu.dev"; the 404 shows the dashboard host instead. */
  suffix?: string;
  /** The suffix comes first (a path after a host: "dash.podu.dev" + "/old-link"). */
  suffixFirst?: boolean;
  size?: 'sm' | 'md' | 'lg';
  href?: string;
  className?: string;
};

/** A pod address in mono: the name in pea, the suffix muted. A link when `href` is set. */
export function Addr({ name, suffix = '.podu.dev', suffixFirst, size = 'sm', href, className }: AddrProps) {
  const cls = [s.addr, size !== 'sm' && s[size], className].filter(Boolean).join(' ');
  const parts = suffixFirst ? (
    <>
      <span className={s.d}>{suffix}</span>
      <span className={s.n}>{name}</span>
    </>
  ) : (
    <>
      <span className={s.n}>{name}</span>
      <span className={s.d}>{suffix}</span>
    </>
  );
  return href ? (
    <Link href={href} className={cls}>
      {parts}
    </Link>
  ) : (
    <span className={cls}>{parts}</span>
  );
}

type RecProps = {
  /** The address (an <Addr>), or nothing for a line that only shows the target (phone rows). */
  from?: React.ReactNode;
  /** Where it points; null for "not pointed" (then `none` is shown in the body font). */
  target: string | null;
  none?: string;
  /** Read "points to" between the two for screen readers (off when the line is decoration). */
  spoken?: boolean;
  className?: string;
};

/** "alice.podu.dev → alice-portfolio.vercel.app". The arrow is drawn, and read as "points to". */
export function RecLine({ from, target, none = 'Not pointed yet', spoken = true, className }: RecProps) {
  return (
    <div className={className ? `${s.rec} ${className}` : s.rec}>
      {from}
      <span className={target ? s.link : `${s.link} ${s.faded}`} aria-hidden="true" />
      {spoken && target && <span className="sr-only">points to</span>}
      {target ? <span className={s.target}>{target}</span> : <span className={`${s.target} ${s.none}`}>{none}</span>}
    </div>
  );
}
