import s from './more-details.module.css';

/**
 * Detail most people don't need, closed until asked for: a native <details> with a 44 px summary, so it works without
 * JavaScript and keyboards and screen readers know it as a disclosure.
 */
export function MoreDetails({ summary = 'More details', children, open }: { summary?: React.ReactNode; children: React.ReactNode; open?: boolean }) {
  return (
    <details className={s.more} open={open}>
      <summary className={s.summary}>
        <span className={s.chev} aria-hidden="true" />
        {summary}
      </summary>
      <div className={s.body}>{children}</div>
    </details>
  );
}
