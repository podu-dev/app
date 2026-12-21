import s from './stat.module.css';

type StatProps = {
  label: React.ReactNode;
  /** The number. null/undefined shows "—" in the placeholder style (no data yet), spoken as "No data". */
  value: React.ReactNode | null | undefined;
  /** A quiet line under the number ("2 need you"). */
  sub?: React.ReactNode;
};

/** One labelled number, as a term/description pair inside <Stats>. */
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

/**
 * A panel of <Stat>s: a description list in a labelled group, up to four across. The group is a wrapper, not a role
 * on the <dl>: a role other than list/none on a <dl> orphans its <dt>/<dd> (axe "dlitem").
 */
export function Stats({ label, children, columns = 4, cards }: { label: string; children: React.ReactNode; columns?: 2 | 3 | 4; /** Each number in a card of its own. */ cards?: boolean }) {
  return (
    <div role="group" aria-label={label}>
      <dl className={cards ? `${s.stats} ${s.cards}` : s.stats} style={{ '--cols': columns } as React.CSSProperties}>
        {children}
      </dl>
    </div>
  );
}
