import { Badge, type BadgeTone } from '@/components/ui/badge';
import type { CronState } from '@/lib/admin/health';
import s from './ops.module.css';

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

export function Addr({ name, md }: { name: string; md?: boolean }) {
  return (
    <span className={md ? `${s.addr} ${s.addrMd}` : s.addr}>
      <span className={s.addrN}>{name}</span>
      <span className={s.addrD}>.podu.dev</span>
    </span>
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function stamp(iso: string | null): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${iso.slice(11, 16)} UTC`;
}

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

export function dayText(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '–';
  return d.getUTCFullYear() === now.getUTCFullYear() ? DAY_FMT.format(d) : DAY_YEAR_FMT.format(d);
}

export const fullDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '–' : DAY_YEAR_FMT.format(d);
};

export function DateField({ label, name, defaultValue }: { label: string; name: string; defaultValue: string }) {
  return (
    <label className={s.dateField}>
      <span className={s.dateLabel}>{label}</span>
      <input type="date" name={name} defaultValue={defaultValue} className={s.dateInput} />
    </label>
  );
}
