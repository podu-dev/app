import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { STALE_BACKUP_DAYS } from '@/lib/cron/backup';
import { DAY_MS } from '@/lib/cron/common';
import { listCronRuns, type CronRun } from '@/lib/cron/runs';
import { deskStatus, type DeskStatus } from '@/lib/desk/outbox';
import { dnsProviderName, type DnsProviderName } from '@/lib/dns/select';
import { getMailStatus, type MailStatus } from '@/lib/mail/connection';
import { oneDriveLine, readOneDriveFacts, type OneDriveLine } from './onedrive-status';
import type { Deps } from '@/lib/pods/service';

const MIN = 60_000;
const HOUR = 60 * MIN;

export type CronJobSpec = {
  job: string;
  label: string;
  every: string;
  staleAfterMs: number;
  href?: string;
};

export const CRON_JOBS: readonly CronJobSpec[] = [
  { job: 'sync', label: 'DNS sync', every: 'Every 5 minutes', staleAfterMs: 30 * MIN, href: '/admin/dns' },
  { job: 'scan', label: 'Health scan', every: 'Every 30 minutes', staleAfterMs: 2 * HOUR },
  { job: 'release', label: 'Release unpointed pods', every: 'Daily, after 04:00 UTC', staleAfterMs: 36 * HOUR },
  { job: 'inactive', label: 'Inactive pods', every: 'Daily, after 03:00 UTC', staleAfterMs: 36 * HOUR },
  { job: 'backup', label: 'Nightly backup', every: 'Nightly, 02:00–03:00 UTC', staleAfterMs: 36 * HOUR },
];

export type CronState = 'ok' | 'failed' | 'stale' | 'never';
export type CronHealth = CronJobSpec & {
  state: CronState;
  lastStartedAt: string | null;
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  summary: unknown;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const ms = (d: Date | null | undefined) => (d ? d.getTime() : null);

export function cronHealth(spec: CronJobSpec, run: CronRun | undefined, now: Date): CronHealth {
  const okAt = ms(run?.lastOkAt);
  const errAt = ms(run?.lastErrorAt);
  let state: CronState;
  if (errAt !== null && (okAt === null || errAt > okAt)) state = 'failed';
  else if (okAt === null) state = 'never';
  else state = now.getTime() - okAt > spec.staleAfterMs ? 'stale' : 'ok';
  return {
    ...spec,
    state,
    lastStartedAt: iso(run?.lastStartedAt),
    lastOkAt: iso(run?.lastOkAt),
    lastErrorAt: iso(run?.lastErrorAt),
    lastError: run?.lastError ?? null,
    summary: run?.lastSummary ?? null,
  };
}

export function cronHealthAll(runs: readonly CronRun[], now: Date): CronHealth[] {
  const byJob = new Map(runs.map((r) => [r.job, r]));
  return CRON_JOBS.map((spec) => cronHealth(spec, byJob.get(spec.job), now));
}

export type BackupHealth = {
  latestCopy: string | null;
  stale: boolean;
  last: 'complete' | 'writing' | 'none';
};

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function backupHealth(run: CronRun | undefined, now: Date): BackupHealth {
  const s = record(run?.lastSummary);
  const day = typeof s.day === 'string' && DAY_RE.test(s.day) ? s.day : null;
  const cutoff = utcDay(new Date(now.getTime() - STALE_BACKUP_DAYS * DAY_MS));
  if (s.ok === true && (s.status === 'complete' || s.status === 'exists') && day) {
    return { latestCopy: day, stale: day < cutoff, last: 'complete' };
  }
  if (s.ok === true && (s.status === 'partial' || s.status === 'busy')) return { latestCopy: null, stale: s.stale !== false, last: 'writing' };
  return { latestCopy: null, stale: true, last: 'none' };
}

export type DbHealth = { ok: boolean; ms: number | null };
export const DB_PING_TIMEOUT_MS = 5_000;

export async function pingDb(db: Db, clock: () => number = () => performance.now()): Promise<DbHealth> {
  const start = clock();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), DB_PING_TIMEOUT_MS);
    });
    await Promise.race([db.execute(sql`select 1`), timeout]);
    return { ok: true, ms: Math.max(0, Math.round(clock() - start)) };
  } catch (e) {
    console.error('Admin health: database ping failed', e instanceof Error ? e.name : 'unknown error');
    return { ok: false, ms: null };
  } finally {
    clearTimeout(timer);
  }
}

export type DnsSetup = { provider: DnsProviderName | 'invalid'; dryRun: boolean };

export function dnsSetup(env: Record<string, string | undefined> = process.env): DnsSetup {
  let provider: DnsSetup['provider'];
  try {
    provider = dnsProviderName();
  } catch {
    provider = 'invalid';
  }
  return { provider, dryRun: env.DNS_DRY_RUN === '1' };
}

export type Health = {
  db: DbHealth;
  cron: CronHealth[] | null;
  backup: BackupHealth | null;
  mail: MailStatus | null;
  oneDrive?: OneDriveLine | null;
  dns: DnsSetup;
  desk: DeskStatus | null;
};

export async function readOrNull<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    console.error(`Admin: ${what} not readable`, e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}

export async function loadHealth(deps: Pick<Deps, 'db'>, now: Date): Promise<Health> {
  const [db, runs, mail, desk, oneDrive] = await Promise.all([
    pingDb(deps.db),
    readOrNull('cron runs', () => listCronRuns(deps.db)),
    readOrNull('mail status', () => getMailStatus(deps.db)),
    readOrNull('desk status', () => deskStatus(deps, now)),
    readOrNull('OneDrive backup status', () => readOneDriveFacts(deps.db)),
  ]);
  return {
    db,
    cron: runs ? cronHealthAll(runs, now) : null,
    backup: runs ? backupHealth(runs.find((r) => r.job === 'backup'), now) : null,
    mail,
    oneDrive: mail && oneDrive ? oneDriveLine(mail.state, oneDrive) : null,
    dns: dnsSetup(),
    desk,
  };
}
