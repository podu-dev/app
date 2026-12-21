import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { TableBox } from '@/components/ui/table-box';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import type { Health } from '@/lib/admin/health';
import type { AiCheckStatus } from '@/lib/security/ai-usage';
import { SYSTEM_HREF, systemProblems } from '@/lib/admin/overview';
import { NeedsList } from '../needs-list';
import { CronBadge, Panel, Section, When } from '../ops-ui';
import s from '../ops.module.css';

const PROVIDER: Record<Health['dns']['provider'], string> = { spaceship: 'Spaceship', azure: 'Azure DNS', fake: 'Fake (in memory, nothing published)', invalid: 'Not valid: check DNS_PROVIDER' };
const MAIL: Record<string, string> = {
  connected: 'Connected',
  needs_reconnect: 'Needs a reconnect',
  not_connected: 'Not connected',
  off_key: 'Off: MAIL_TOKEN_KEY missing or invalid',
  off_config: 'Not set up on this deployment',
};

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "2027-03-01" → "1 Mar" (the full date is in the title). */
function Day({ ymd }: { ymd: string }) {
  const d = new Date(`${ymd}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? <>{ymd}</> : <time dateTime={ymd} title={ymd}>{DAY.format(d)}</time>;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const AI_STATE: Record<AiCheckStatus['state'], { word: string; tone: 'ok' | 'outline' | 'warn' }> = {
  on: { word: 'On', tone: 'ok' },
  off: { word: 'Off (no key)', tone: 'outline' },
  paused: { word: 'Paused (monthly cap reached)', tone: 'warn' },
};

/** The AI page check row: on, off or paused, and this month's spend against the cap. */
function aiItem(ai: AiCheckStatus | null | undefined) {
  if (ai === undefined) return [];
  const value = !ai ? (
    'Not readable'
  ) : (
    <span className={s.badges}>
      <Badge tone={AI_STATE[ai.state].tone} dot>
        {AI_STATE[ai.state].word}
      </Badge>
      {`${usd(ai.spentUsd)} of ${usd(ai.capUsd)} this month · ${ai.calls} ${ai.calls === 1 ? 'check' : 'checks'}`}
    </span>
  );
  return [{ key: 'ai', label: 'AI page check', value }];
}

function healthItems(h: Health, now: Date) {
  const sync = h.cron?.find((j) => j.job === 'sync');
  const desk = h.desk;
  return [
    { key: 'db', label: 'Database', value: h.db.ok ? <Badge tone="ok" dot>{`OK · ${h.db.ms} ms`}</Badge> : <Badge tone="bad" dot>Not answering</Badge> },
    {
      key: 'dns',
      label: 'DNS provider',
      value: (
        <span className={s.badges}>
          {PROVIDER[h.dns.provider]}
          {h.dns.dryRun && <Badge tone="outline">Dry-run on</Badge>}
        </span>
      ),
    },
    {
      key: 'sync',
      label: 'Last DNS sync',
      value: (
        <Link href="/admin/dns" className={s.badges}>
          {sync ? (
            <>
              <CronBadge state={sync.state} />
              {sync.lastOkAt ? <When iso={sync.lastOkAt} text={agoText(sync.lastOkAt, now)} /> : 'No good run yet'}
            </>
          ) : (
            'Not readable'
          )}
          <span className="sr-only"> (open DNS and journal)</span>
        </Link>
      ),
    },
    {
      key: 'backup',
      label: 'Backup',
      value: !h.backup ? (
        'Not readable'
      ) : h.backup.latestCopy ? (
        <span className={s.badges}>
          <Badge tone={h.backup.stale ? 'bad' : 'ok'} dot>
            {h.backup.stale ? 'Out of date' : 'OK'}
          </Badge>
          <Day ymd={h.backup.latestCopy} />
        </span>
      ) : (
        <Badge tone={h.backup.stale ? 'bad' : 'info'} dot>
          {h.backup.last === 'writing' ? (h.backup.stale ? 'Out of date' : 'Writing today’s copy') : 'No copy known'}
        </Badge>
      ),
    },
    {
      key: 'mail',
      label: 'Mail',
      value: h.mail ? (
        <Badge tone={h.mail.state === 'connected' && !h.mail.failing ? 'ok' : h.mail.state === 'off_config' ? 'outline' : 'bad'} dot={h.mail.state !== 'off_config'}>
          {h.mail.state === 'connected' && h.mail.failing ? 'Connected, last send failed' : (MAIL[h.mail.state] ?? h.mail.state)}
        </Badge>
      ) : (
        'Not readable'
      ),
    },
    {
      key: 'onedrive',
      label: 'OneDrive copy',
      value: !h.oneDrive ? (
        'Not readable'
      ) : h.oneDrive.lastCopy ? (
        <span className={s.badges}>
          <Badge tone="ok" dot>
            OK
          </Badge>
          <Day ymd={h.oneDrive.lastCopy} />
        </span>
      ) : (
        <span className={s.small}>{h.oneDrive.text}</span>
      ),
    },
    {
      key: 'desk',
      label: 'Podu Desk',
      value: !desk ? (
        'Not readable'
      ) : (
        <span className={s.badges}>
          <Badge tone={!desk.configured ? 'warn' : desk.gaveUp > 0 ? 'bad' : 'ok'} dot>
            {!desk.configured ? 'Desk intake not configured' : desk.gaveUp > 0 ? 'Failing' : 'OK'}
          </Badge>
          {desk.gaveUp > 0 ? `${desk.pending} waiting · ${desk.gaveUp} failed` : `${desk.pending} waiting`}
        </span>
      ),
    },
  ];
}

function JobsTable({ jobs, now }: { jobs: NonNullable<Health['cron']>; now: Date }) {
  return (
    <TableBox label="Scheduled jobs table">
      <table>
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Runs</th>
            <th scope="col">State</th>
            <th scope="col">Last good run</th>
            <th scope="col">Last error</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.job}>
              <td>
                {j.href ? (
                  <Link href={j.href} className={s.cellLink}>
                    {j.label}
                  </Link>
                ) : (
                  j.label
                )}
              </td>
              <td>{j.every}</td>
              <td>
                <CronBadge state={j.state} />
              </td>
              <td>{j.lastOkAt ? <When iso={j.lastOkAt} text={agoText(j.lastOkAt, now)} /> : <span className={s.muted}>–</span>}</td>
              <td>
                {j.lastErrorAt ? (
                  <>
                    <When iso={j.lastErrorAt} text={agoText(j.lastErrorAt, now)} />
                    {j.lastError && <span className={`${s.cellSub} ${s.mono}`}>{j.lastError}</span>}
                  </>
                ) : (
                  <span className={s.muted}>–</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

/**
 * Admin › System, below its heading: current problems first (the same items Overview lists, without the button back
 * to this page), then the health facts and the scheduled jobs. Anything not readable says so; the rest still draws.
 */
export function SystemView({ health, ai, now }: { health: Health; ai?: AiCheckStatus | null; now: Date }) {
  const problems = systemProblems(health, now).map(({ href, linkLabel, ...rest }) => (href === SYSTEM_HREF ? rest : { ...rest, href, linkLabel }));
  return (
    <>
      {problems.length === 0 ? (
        <Callout tone="ok" title="All checks are OK." />
      ) : (
        <Section id="problems" title="Problems">
          <NeedsList items={problems} empty={null} />
        </Section>
      )}
      <Panel id="health" title="System health">
        <dl className={s.healthRows}>
          {[...healthItems(health, now), ...aiItem(ai)].map((i) => (
            <div key={i.key} className={s.healthRow}>
              <dt>{i.label}</dt>
              <dd>{i.value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      <Section id="jobs" title="Scheduled jobs">
        {health.cron ? <JobsTable jobs={health.cron} now={now} /> : <Callout tone="warn" title="Job runs are not readable right now." />}
      </Section>
    </>
  );
}
