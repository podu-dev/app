import s from './more-details.module.css';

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
