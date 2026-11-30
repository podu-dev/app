import s from './stat.module.css';

type StatProps = {
  label: React.ReactNode;
  value: React.ReactNode | null | undefined;
  sub?: React.ReactNode;
};

export function Stat({ label, value, sub }: StatProps) {
  const empty = value === null || value === undefined || value === '';
  return (
    <div className={s.stat}>
      <dt className={s.k}>{label}</dt>
      <dd className={empty ? `${s.v} ${s.ph}` : s.v}>
        {empty ? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">No data</span>
          </>
        ) : (
          value
        )}
      </dd>
      {sub && <dd className={s.s}>{sub}</dd>}
    </div>
  );
}

export function Stats({ label, children, columns = 4 }: { label: string; children: React.ReactNode; columns?: 2 | 3 | 4 }) {
  return (
    <div role="group" aria-label={label}>
      <dl className={s.stats} style={{ '--cols': columns } as React.CSSProperties}>
        {children}
      </dl>
    </div>
  );
}
