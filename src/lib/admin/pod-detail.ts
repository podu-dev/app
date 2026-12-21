import { desc, eq } from 'drizzle-orm';
import { abuseReports, dnsRecords, mxRequests, nameRequests, nsRequests, pods, users, type AiCheck, type LastScan } from '@/db/schema';
import { journalKey } from '@/lib/dns/journal';
import { dnsProviderName } from '@/lib/dns/select';
import { PERMANENT_DNS_ERROR } from '@/lib/pods/constants';
import { podState, type PodState } from '@/lib/pods/lifecycle';
import type { PodRecords } from '@/lib/pods/records';
import { recordRowsOf } from '@/lib/pods/record-rows';
import { normName, type Deps } from '@/lib/pods/service';
import { sharedTxtByPod, type SharedTxtEntry } from '@/lib/pods/shared-sync';
import { syncState, type SyncState } from '@/lib/pods/sync-state';
import { podAudit, type AuditRow } from './audit';
import { RESYNCABLE } from './pods';

/**
 * Admin › Pods › one pod (/admin/pods/<name>): the full row, each record with its DNS sync state, the
 * write journal rows for the pod, its shared verification values, its reports, requests and audit rows, and which
 * actions apply. Read-only; the actions go through the existing admin APIs.
 */

const ERROR_MAX = 300;
const LIST_MAX = 20;

/** 'removed': the pod is taken down, so its records are out of DNS (they come back on restore). */
export type AdminRecord = { name: string; type: string; value: string; sync: SyncState | { kind: 'removed' } };
export type AdminRequest = { kind: 'ns' | 'mx' | 'name'; id: number; status: 'open' | 'approved' | 'rejected'; summary: string; reason: string; createdAt: string; decidedAt: string | null; decidedBy: string | null; note: string | null };
export type AdminPodReport = { id: number; reason: string; status: 'open' | 'actioned' | 'dismissed'; createdAt: string };

export type AdminPodDetail = {
  pod: {
    id: number;
    name: string;
    host: string | null;
    status: string;
    state: PodState;
    records: PodRecords;
    createdAt: string;
    updatedAt: string;
    pointedAt: string | null;
    reservedUntil: string | null;
    dnsSyncedAt: string | null;
    /** The stored error without the "permanent: " prefix, capped; null when none. */
    dnsError: { permanent: boolean; text: string } | null;
    lastScan: LastScan | null;
    /** The latest AI page check (first week only); admins only, never shown to the owner. */
    aiCheck: AiCheck | null;
    brokenSince: string | null;
  };
  owner: { id: number; login: string; banned: boolean; podLimit: number | null; pods: number };
  records: AdminRecord[];
  /** Whether the DNS provider keeps the write journal (Spaceship). Before the cutover the journal is empty. */
  journaled: boolean;
  journal: { id: number; type: string; name: string; value: string; writtenAt: string }[];
  shared: SharedTxtEntry[];
  reports: AdminPodReport[];
  requests: AdminRequest[];
  audit: AuditRow[];
  actions: { resync: boolean; takedown: boolean; restore: boolean; release: boolean };
};

function providerJournals(): boolean {
  try {
    return dnsProviderName() === 'spaceship';
  } catch {
    return false;
  }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function errorOf(raw: string | null): AdminPodDetail['pod']['dnsError'] {
  if (!raw) return null;
  const permanent = raw.startsWith(PERMANENT_DNS_ERROR);
  const text = permanent ? raw.slice(PERMANENT_DNS_ERROR.length) : raw;
  return { permanent, text: text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX)}…` : text };
}

/** One pod for Admin, or null when no pod has that name. */
export async function getAdminPodDetail(deps: Pick<Deps, 'db'>, rawName: string, now: Date, opts: { journaled?: boolean } = {}): Promise<AdminPodDetail | null> {
  const name = normName(rawName);
  const [row] = await deps.db
    .select({ p: pods, login: users.login, bannedAt: users.bannedAt, podLimit: users.podLimit })
    .from(pods)
    .innerJoin(users, eq(users.id, pods.userId))
    .where(eq(pods.name, name));
  if (!row) return null;
  const p = row.p;
  const journaled = opts.journaled ?? providerJournals();
  const [owned, journal, shared, reports, ns, mx, names, audit] = await Promise.all([
    deps.db.select({ id: pods.id }).from(pods).where(eq(pods.userId, p.userId)),
    deps.db.select().from(dnsRecords).where(eq(dnsRecords.podId, p.id)).orderBy(desc(dnsRecords.writtenAt), desc(dnsRecords.id)).limit(100),
    sharedTxtByPod(deps.db, [p.id], now),
    deps.db.select().from(abuseReports).where(eq(abuseReports.podName, p.name)).orderBy(desc(abuseReports.createdAt), desc(abuseReports.id)).limit(LIST_MAX),
    deps.db.select().from(nsRequests).where(eq(nsRequests.podId, p.id)).orderBy(desc(nsRequests.createdAt)).limit(LIST_MAX),
    deps.db.select().from(mxRequests).where(eq(mxRequests.podId, p.id)).orderBy(desc(mxRequests.createdAt)).limit(LIST_MAX),
    deps.db
      .select()
      .from(nameRequests)
      .where(eq(nameRequests.name, p.name))
      .orderBy(desc(nameRequests.createdAt))
      .limit(LIST_MAX),
    podAudit(deps, p.name, LIST_MAX),
  ]);
  const keys = new Set(journal.map(journalKey));
  const ctx = { status: p.status, dnsError: p.dnsError, journal: journaled ? keys : null };
  const records: AdminRecord[] = recordRowsOf(p.name, p.records).map((r) => ({ ...r, sync: p.status === 'suspended' ? { kind: 'removed' } : syncState(r, ctx) }));
  const decided = (r: { decidedAt: Date | null; decidedBy: string | null; decisionNote: string | null }) => ({ decidedAt: iso(r.decidedAt), decidedBy: r.decidedBy, note: r.decisionNote });
  const requests: AdminRequest[] = [
    ...ns.map((r) => ({ kind: 'ns' as const, id: r.id, status: r.status, summary: r.nameservers.join(', '), reason: r.reason, createdAt: r.createdAt.toISOString(), ...decided(r) })),
    ...mx.map((r) => ({ kind: 'mx' as const, id: r.id, status: r.status, summary: `${r.provider}: ${r.mailServers.map((m) => m.host).join(', ')}`, reason: r.reason, createdAt: r.createdAt.toISOString(), ...decided(r) })),
    ...names.map((r) => ({ kind: 'name' as const, id: r.id, status: r.status, summary: r.name, reason: r.reason, createdAt: r.createdAt.toISOString(), ...decided(r) })),
  ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const banned = row.bannedAt !== null;
  return {
    pod: {
      id: p.id,
      name: p.name,
      host: p.host,
      status: p.status,
      state: podState(p, now),
      records: p.records,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      pointedAt: iso(p.pointedAt),
      reservedUntil: iso(p.reservedUntil),
      dnsSyncedAt: iso(p.dnsSyncedAt),
      dnsError: errorOf(p.dnsError),
      lastScan: p.lastScan,
      aiCheck: p.aiCheck,
      brokenSince: iso(p.brokenSince),
    },
    owner: { id: p.userId, login: row.login, banned, podLimit: row.podLimit, pods: owned.length },
    records,
    journaled,
    journal: journal.map((j) => ({ id: j.id, type: j.type, name: j.name, value: j.value, writtenAt: j.writtenAt.toISOString() })),
    shared: shared.get(p.id) ?? [],
    reports: reports.map((r) => ({ id: r.id, reason: r.reason, status: r.status, createdAt: r.createdAt.toISOString() })),
    requests,
    audit,
    actions: {
      resync: RESYNCABLE.includes(p.status),
      takedown: p.status !== 'suspended' && p.status !== 'deleting',
      restore: p.status === 'suspended' && !banned,
      release: p.status === 'suspended',
    },
  };
}
