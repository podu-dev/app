import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { CronState } from '@/lib/admin/health';
import s from './ops.module.css';

/**
 * Shared pieces of the Admin operations pages: the page frame with its heading, a pod address, times,
 * and the cron state badge. Server components; no client code.
 */

/** An admin page: one h1, an optional line under it and actions on the right. */
export function AdminPage({ title, sub, actions, children }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={s.page}>
      <div className={s.head}>
        <div className={s.headText}>
          <h1 className={s.h1}>{title}</h1>
          {sub && <p className={s.sub}>{sub}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/** "alice.podu.dev" with the name in the pea colour (design .addr). */
export function Addr({ name, md }: { name: string; md?: boolean }) {
  return (
    <span className={md ? `${s.addr} ${s.addrMd}` : s.addr}>
      <span className={s.addrN}>{name}</span>
      <span className={s.addrD}>.podu.dev</span>
    </span>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "1 Mar 2027, 12:00 UTC" (UTC, so server and screen agree), or "–" for none. */
export function stamp(iso: string | null): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${iso.slice(11, 16)} UTC`;
}

/** A time as text with the full date in a <time> element for assistive tech and hover. */
export function When({ iso, text }: { iso: string | null; text?: string }) {
  if (!iso) return <span className={s.muted}>–</span>;
  return (
    <time dateTime={iso} title={stamp(iso)}>
      {text ?? stamp(iso)}
    </time>
  );
}

const CRON: Record<CronState, { tone: BadgeTone; word: string }> = {
  ok: { tone: 'ok', word: 'OK' },
  failed: { tone: 'bad', word: 'Failed' },
  stale: { tone: 'warn', word: 'Late' },
  never: { tone: 'warn', word: 'Never ran' },
};

export function CronBadge({ state }: { state: CronState }) {
  return (
    <Badge tone={CRON[state].tone} dot>
      {CRON[state].word}
    </Badge>
  );
}

/** A section with an h2 and an optional link or action on the right. */
export function Section({ id, title, aside, children }: { id: string; title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={s.section} aria-labelledby={id}>
      <div className={s.sectionHead}>
        <h2 id={id} className={s.h2}>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A panel with a heading bar (design .panel + .panel-head). */
export function Panel({ id, title, aside, children, foot }: { id: string; title: string; aside?: React.ReactNode; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <section className={s.panel} aria-labelledby={id}>
      <div className={s.panelHead}>
        <h2 id={id} className={s.h3}>
          {title}
        </h2>
        {aside}
      </div>
      {children}
      {foot && <div className={s.panelFoot}>{foot}</div>}
    </section>
  );
}

const DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const DAY_YEAR_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A date in a table: "22 Nov" this year, "22 Nov 2025" otherwise (UTC). */
export function dayText(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  return d.getUTCFullYear() === now.getUTCFullYear() ? DAY_FMT.format(d) : DAY_YEAR_FMT.format(d);
}

/** "22 Nov 2026" (UTC). */
export const fullDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '–' : DAY_YEAR_FMT.format(d);
};

/** A labelled date box for a filter form (the label is shown: a bare date box says nothing). */
export function DateField({ label, name, defaultValue }: { label: string; name: string; defaultValue: string }) {
  return (
    <label className={s.dateField}>
      <span className={s.dateLabel}>{label}</span>
      <input type="date" name={name} defaultValue={defaultValue} className={s.dateInput} />
    </label>
  );
}
