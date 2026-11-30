import Link from 'next/link';
import s from './rec-line.module.css';

type AddrProps = {
  name: string;
  suffix?: string;
  suffixFirst?: boolean;
  size?: 'sm' | 'md' | 'lg';
  href?: string;
  className?: string;
};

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
  from?: React.ReactNode;
  target: string | null;
  none?: string;
  spoken?: boolean;
  className?: string;
};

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
