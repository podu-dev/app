import Link from 'next/link';
import btn from '@/components/button.module.css';
import { StateChip } from '@/components/dash/state-chip';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { KvList, type KvItem } from '@/components/ui/kv-list';
import { EmptyState } from '@/components/ui/states';
import { Pager, TableBox, tableCell } from '@/components/ui/table-box';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { cronHealth, CRON_JOBS, dnsSetup, readOrNull } from '@/lib/admin/health';
import { dnsProblems, JOURNAL_PAGE, JOURNAL_TYPES, journalQuery, listJournal, sharedSets, syncFacts, type JournalQuery, type SharedSetState, type SyncFacts } from '@/lib/admin/dns-ops';
import { listCronRuns } from '@/lib/cron/runs';
import { getDeps } from '@/lib/deps';
import { adminMetadata, param, query, type SearchParams } from '../shell';
import { Addr, AdminPage, CronBadge, Panel, Section, When } from '../ops-ui';
import { ResyncButton } from './resync-button';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('DNS and journal');

const PROVIDER: Record<string, string> = { spaceship: 'Spaceship', azure: 'Azure DNS', fake: 'Fake (in memory)', invalid: 'Not valid' };
const SHARED: Record<SharedSetState, { word: string; tone: BadgeTone }> = {
  in_sync: { word: 'In sync', tone: 'ok' },
  waiting: { word: 'Waiting for the sync', tone: 'warn' },
  writing: { word: 'Being written', tone: 'info' },
};

const journalHref = (q: JournalQuery, page: number) => query('/admin/dns', { q: q.q, type: q.type, page: page === 1 ? undefined : page }) + '#journal';

function syncItems(f: SyncFacts | null): KvItem[] {
  if (!f) return [{ key: 'none', label: 'Last run', value: 'No counts from the last run.' }];
  const items: KvItem[] = [];
  if (f.pending) items.push({ key: 'pending', label: 'Setting up', value: `${f.pending.tried} tried, ${f.pending.active} now live, ${f.pending.failed} failed, ${f.pending.permanent} refused for good` });
  if (f.deleting) items.push({ key: 'deleting', label: 'Releasing', value: `${f.deleting.tried} tried, ${f.deleting.done} done, ${f.deleting.failed} failed` });
  if (f.reserved) items.push({ key: 'reserved', label: 'Reserved (TXT)', value: `${f.reserved.tried} tried, ${f.reserved.done} done, ${f.reserved.failed} failed` });
  if (f.shared) items.push({ key: 'shared', label: 'Shared sets', value: `${f.shared.synced} written, ${f.shared.failed} failed, ${f.shared.removed} values removed` });
  if (f.drift) items.push({ key: 'drift', label: 'Drift check', value: f.drift === 'not-due' ? 'Not due (hourly)' : f.drift });
  if (f.requests !== null) items.push({ key: 'req', label: 'Provider calls', value: f.budget !== null ? `${f.requests} of ${f.budget}` : String(f.requests) });
  return items;
}

/** Admin › DNS and journal: the last sync, pods whose DNS write failed (with Re-sync), the shared sets and the write journal. */
export default async function AdminDnsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/dns', sp));
  const deps = getDeps();
  const now = new Date();
  const jq = journalQuery({ q: param(sp, 'q'), type: param(sp, 'type'), page: param(sp, 'page') });
  const [runs, problems, shared, journal] = await Promise.all([
    readOrNull('cron runs', () => listCronRuns(deps.db)),
    dnsProblems(deps, now),
    sharedSets(deps, now),
    listJournal(deps, jq),
  ]);
  const syncSpec = CRON_JOBS.find((j) => j.job === 'sync')!;
  const sync = runs ? cronHealth(syncSpec, runs.find((r) => r.job === 'sync'), now) : null;
  const dns = dnsSetup();
  const permanent = problems.filter((p) => p.kind === 'permanent').length;
  const from = journal.total === 0 ? 0 : (jq.page - 1) * JOURNAL_PAGE + 1;
  const to = Math.min(journal.total, jq.page * JOURNAL_PAGE);
  return (
    <AdminPage title="DNS and journal" sub="What the DNS sync did last, pods whose records didn’t go through, and every record Podu has written. Read-only, except Re-sync.">
      {dns.dryRun && (
        <Callout tone="info" title="DNS dry-run is on.">
          The provider is called without changing anything, so nothing here reaches public DNS.
        </Callout>
      )}
      <div className={s.grid}>
        <Panel id="sync" title="Last DNS sync" aside={sync ? <CronBadge state={sync.state} /> : undefined}>
          <div className={s.panelBody}>
            {sync ? (
              <>
                <KvList
                  items={[
                    { key: 'every', label: 'Runs', value: syncSpec.every },
                    { key: 'ok', label: 'Last good run', value: sync.lastOkAt ? <When iso={sync.lastOkAt} text={agoText(sync.lastOkAt, now)} /> : 'None yet' },
                    {
                      key: 'err',
                      label: 'Last error',
                      value: sync.lastErrorAt ? (
                        <>
                          <When iso={sync.lastErrorAt} text={agoText(sync.lastErrorAt, now)} />
                          {sync.lastError && <span className={`${s.cellSub} ${s.mono}`}>{sync.lastError}</span>}
                        </>
                      ) : (
                        'None'
                      ),
                    },
                  ]}
                />
                <KvList items={syncItems(syncFacts(sync.summary))} />
              </>
            ) : (
              <p className={s.small}>Sync runs are not readable right now.</p>
            )}
          </div>
        </Panel>
        <Panel id="provider" title="Provider">
          <div className={s.panelBody}>
            <KvList
              items={[
                { key: 'p', label: 'DNS provider', value: PROVIDER[dns.provider] },
                { key: 'd', label: 'Dry-run', value: dns.dryRun ? <Badge tone="outline">On</Badge> : 'Off' },
                { key: 'n', label: 'Pods with DNS errors', value: problems.length === 0 ? 'None' : `${problems.length} (${permanent} refused for good)` },
              ]}
            />
            <p className={s.small}>Podu only touches a record its own journal says it wrote. The sync retries failed writes every 5 minutes; a write refused for good waits for a Re-sync.</p>
          </div>
        </Panel>
      </div>

      <Section id="problems" title="Pods with DNS errors">
        {problems.length === 0 ? (
          <EmptyState title="No DNS errors" icon="globe">
            Every pod’s last DNS write went through.
          </EmptyState>
        ) : (
          <TableBox label="Pods with DNS errors table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Pod</th>
                  <th scope="col">State</th>
                  <th scope="col">Error</th>
                  <th scope="col">Changed</th>
                  <th scope="col" className={tableCell.r}>
                    <span className="sr-only">Re-sync</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {problems.map((p) => (
                  <tr key={p.id}>
                    <td className={s.podCell}>
                      <Addr name={p.name} />
                      <span className={s.cellSub}>@{p.owner}</span>
                    </td>
                    <td>
                      <StateChip state={p.state} />
                    </td>
                    <td className={tableCell.wrap}>
                      <Badge tone={p.kind === 'permanent' ? 'bad' : 'warn'}>{p.kind === 'permanent' ? 'Refused for good' : 'Retrying'}</Badge>
                      <span className={`${s.cellSub} ${s.mono} ${s.wrapText}`}>{p.error}</span>
                    </td>
                    <td>
                      <When iso={p.updatedAt} text={agoText(p.updatedAt, now)} />
                    </td>
                    <td className={tableCell.r}>{p.canResync ? <ResyncButton name={p.name} /> : <span className={s.small}>Taken down or releasing</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>

      <Section id="shared" title="Shared verification sets">
        {shared.length === 0 ? (
          <p className={s.small}>No shared values yet. A pod’s Vercel value for _vercel.podu.dev shows up here.</p>
        ) : (
          <TableBox label="Shared verification sets table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Set</th>
                  <th scope="col">Values</th>
                  <th scope="col">Version</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {shared.map((x) => (
                  <tr key={x.label}>
                    <td>
                      <span className={s.mono}>{x.label}.podu.dev</span>
                    </td>
                    <td>{x.values}</td>
                    <td>
                      {x.appliedVersion} of {x.version} written
                    </td>
                    <td>
                      <Badge tone={SHARED[x.state].tone}>{SHARED[x.state].word}</Badge>
                      {x.alertedAt && (
                        <span className={s.cellSub}>
                          Refused by the provider, mailed <When iso={x.alertedAt} text={agoText(x.alertedAt, now)} />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>

      <Section id="journal" title="Write journal">
        <form method="get" action="/admin/dns#journal" role="search" aria-label="Search the journal">
          <Toolbar>
            <SearchField label="Search name, value or pod" name="q" defaultValue={jq.q} maxLength={100} />
            <SelectField label="Record type" name="type" defaultValue={jq.type} options={[{ value: '', label: 'Any type' }, ...JOURNAL_TYPES.map((t) => ({ value: t, label: t }))]} />
            <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
              Search
            </button>
            {(jq.q || jq.type) && (
              <Link href="/admin/dns#journal" className={s.tapLink}>
                Clear
              </Link>
            )}
          </Toolbar>
        </form>
        {journal.rows.length === 0 ? (
          <EmptyState title={jq.q || jq.type ? 'No records match' : 'The journal is empty'} icon="history">
            {jq.q || jq.type ? 'Try another search.' : 'Records show up here as Podu writes them.'}
          </EmptyState>
        ) : (
          <TableBox
            label="Write journal table"
            footer={
              <Pager
                from={from}
                to={to}
                total={journal.total}
                prevHref={jq.page > 1 ? journalHref(jq, jq.page - 1) : undefined}
                nextHref={to < journal.total ? journalHref(jq, jq.page + 1) : undefined}
              />
            }
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Name</th>
                  <th scope="col">Value</th>
                  <th scope="col">Pod</th>
                  <th scope="col">Written</th>
                </tr>
              </thead>
              <tbody>
                {journal.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Badge tone="outline">{r.type}</Badge>
                    </td>
                    <td>
                      <span className={s.mono}>{r.name}</span>
                    </td>
                    <td className={tableCell.wrap}>
                      <span className={`${s.mono} ${s.wrapText}`}>{r.value}</span>
                    </td>
                    <td>{r.podName ? <span className={s.mono}>{r.podName}</span> : <span className={s.small}>{`Pod ${r.podId}, gone`}</span>}</td>
                    <td>
                      <When iso={r.writtenAt} text={agoText(r.writtenAt, now)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>
    </AdminPage>
  );
}
