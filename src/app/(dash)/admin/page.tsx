import Link from 'next/link';
import { Callout } from '@/components/ui/callout';
import { Stat, Stats } from '@/components/ui/stat';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { requireAdminPage } from '@/lib/auth/require';
import { loadOverview } from '@/lib/admin/overview';
import { KIND_LABEL } from '@/lib/admin/queue';
import { getDeps } from '@/lib/deps';
import { adminMetadata } from './shell';
import { NeedsList } from './needs-list';
import { AdminPage, Panel, Section, When } from './ops-ui';
import s from './ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Overview');

/**
 * Admin Overview, one screen for a daily look: what needs you (reports, requests, DNS and system problems, each with a
 * button), three totals, and the latest requests and activity. The technical detail lives on Admin › System.
 */
export default async function AdminOverviewPage() {
  await requireAdminPage('/admin');
  const now = new Date();
  const ov = await loadOverview(getDeps(), now);
  const p = ov.pending;
  const openReq = p ? p.ns.open + p.mx.open + p.names.open : null;
  const live = ov.pods ? (ov.pods.states.find((x) => x.key === 'live')?.count ?? 0) : null;
  return (
    <AdminPage title="Overview" sub="Anything that needs you comes first.">
      <Section id="needs-you" title="Needs you">
        <NeedsList items={ov.needs} empty={<Callout tone="ok" title="Nothing needs you." />} />
      </Section>

      <Section id="totals" title="Totals">
      <Stats label="Totals" columns={3} cards>
        <Stat label="Pods" value={live} sub={ov.pods ? `Live now, ${ov.pods.total} in total` : undefined} />
        <Stat label="Users" value={ov.users?.activeWeek} sub={ov.users ? `Signed in this week, ${ov.users.total} in total` : undefined} />
        <Stat label="Open requests" value={openReq} sub={p ? `${p.mx.open} MX, ${p.ns.open} NS, ${p.names.open} name` : undefined} />
      </Stats>
      </Section>

      <div className={s.grid}>
        <Panel
          id="waiting"
          title="Waiting for review"
          aside={
            <Link href="/admin/queue" className={s.tapLink}>
              Open the queue
            </Link>
          }
        >
          {ov.waiting && ov.waiting.length > 0 ? (
            <ul className={s.list}>
              {ov.waiting.map((w) => (
                <li key={`${w.kind}-${w.id}`}>
                  <span className={s.grow}>
                    {KIND_LABEL[w.kind]} for <span className={s.mono}>{w.name}</span>
                    {w.provider ? `, ${w.provider}` : ''}
                  </span>
                  <span className={s.when}>
                    <When iso={w.createdAt} text={agoText(w.createdAt, now)} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className={s.panelBody}>
              <p className={s.small}>{ov.waiting ? 'No open requests.' : 'Requests are not readable right now.'}</p>
            </div>
          )}
        </Panel>
        <Panel
          id="recent"
          title="Recent activity"
          aside={
            <Link href="/admin/audit" className={s.tapLink}>
              Audit log
            </Link>
          }
        >
          {ov.recent && ov.recent.length > 0 ? (
            <ul className={s.list}>
              {ov.recent.map((a) => (
                <li key={a.id}>
                  <span className={s.grow}>
                    {a.actor === 'system' ? 'Podu' : a.actor} · {a.action.replace(/_/g, ' ')}
                    {a.podName && (
                      <>
                        {' '}
                        <span className={s.mono}>{a.podName}</span>
                      </>
                    )}
                  </span>
                  <span className={s.when}>
                    <When iso={a.at} text={agoText(a.at, now)} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className={s.panelBody}>
              <p className={s.small}>{ov.recent ? 'Nothing yet.' : 'Activity is not readable right now.'}</p>
            </div>
          )}
        </Panel>
      </div>
    </AdminPage>
  );
}
