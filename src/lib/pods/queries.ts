import { and, asc, eq, gte, inArray, or } from 'drizzle-orm';
import { auditLog, pods, users } from '@/db/schema';
import type { KnownProvider } from '@/lib/account/provider-login';
import { maskActor, maskLogin } from './mask-login';
import { accountLogin, githubLogin } from '@/lib/account/sign-ins';
import type { Deps, SessionUser } from './service';
import type { PodRecords } from './records';
import { podState, type PodState } from './lifecycle';
import { sharedTxtByPod, type SharedTxtEntry } from './shared-sync';
import { txtRows, type MyTxtRow } from './txt-presets';

export type { MyTxtRow } from './txt-presets';
export type MyPod = {
  name: string;
  host: string | null;
  status: 'reserved' | 'pending' | 'active' | 'broken' | 'suspended' | 'deleting';
  state: PodState;
  records: PodRecords;
  txt: MyTxtRow[];
  reservedUntil: string | null;
  createdAt: string;
  brokenSince: string | null;
  dnsError: string | null;
  sharedTxt: SharedTxtEntry[];
  lastCheck: { at: string; reaches: boolean | null; resolves?: boolean | null; flagged?: boolean | null } | null;
};
export type PublicPod = {
  name: string;
  owner: string;
  ownerProvider: KnownProvider;
  status: 'reserved' | 'live' | 'setting-up' | 'not-reaching' | 'taken-down';
  records: PodRecords;
  claimedAt: string;
  lastScan: { at: string; clean: boolean } | null;
  history: { action: 'claimed' | 'changed' | 'taken-down'; at: string; by: string }[];
  verification: { name: string; value: string }[];
};

const clock = (d: Pick<Deps, 'now'>) => (d.now ?? (() => new Date()))();
const BROKEN_MSG = "Your host isn't answering yet.";
const PUBLIC_STATUS: Record<string, PublicPod['status'] | undefined> = {
  reserved: 'reserved',
  active: 'live',
  pending: 'setting-up',
  broken: 'not-reaching',
  suspended: 'taken-down',
};
function publicScan(raw: unknown): PublicPod['lastScan'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { at, safe_browsing: sb } = raw as Record<string, unknown>;
  if (typeof at !== 'string' || typeof sb !== 'boolean') return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  return { at: when.toISOString(), clean: !sb };
}

function ownerCheck(raw: unknown): MyPod['lastCheck'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { at, reaches, resolves, safe_browsing: safe } = raw as Record<string, unknown>;
  if (typeof at !== 'string') return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  return {
    at: when.toISOString(),
    reaches: typeof reaches === 'boolean' ? reaches : null,
    resolves: typeof resolves === 'boolean' ? resolves : null,
    flagged: typeof safe === 'boolean' ? safe : null,
  };
}

const HISTORY_ACTION = { claim: 'claimed', update: 'changed', takedown: 'taken-down' } as const;

type PodRow = typeof pods.$inferSelect;

export function toMyPod(p: PodRow, githubLogin: string, shared: SharedTxtEntry[], now: Date): MyPod {
  return {
    name: p.name,
    host: p.host,
    status: p.status as MyPod['status'],
    state: podState(p, now),
    records: p.records,
    txt: txtRows(p.records, githubLogin),
    reservedUntil: p.reservedUntil ? p.reservedUntil.toISOString() : null,
    createdAt: p.createdAt.toISOString(),
    brokenSince: p.brokenSince ? p.brokenSince.toISOString() : null,
    dnsError: p.status === 'broken' ? BROKEN_MSG : null,
    sharedTxt: shared,
    lastCheck: ownerCheck(p.lastScan),
  };
}

export async function listMyPods(deps: Deps, user: SessionUser): Promise<MyPod[]> {
  const rows = await deps.db.select().from(pods).where(eq(pods.userId, user.id)).orderBy(asc(pods.createdAt), asc(pods.id));
  const now = clock(deps);
  const [shared, ghLogin] = await Promise.all([sharedTxtByPod(deps.db, rows.map((p) => p.id), now), githubLogin(deps.db, user.id, user.login)]);
  return rows.map((p) => toMyPod(p, ghLogin, shared.get(p.id) ?? [], now));
}

export async function getPublicPod(deps: Deps, name: string): Promise<PublicPod | null> {
  const n = name.trim().toLowerCase();
  const [row] = await deps.db
    .select({ pod: pods, owner: users.login })
    .from(pods)
    .innerJoin(users, eq(users.id, pods.userId))
    .where(eq(pods.name, n));
  if (!row) return null;
  const status = PUBLIC_STATUS[row.pod.status];
  if (!status) return null;
  const events = await deps.db
    .select({ action: auditLog.action, at: auditLog.createdAt, actor: auditLog.actor })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.podName, n),
        inArray(auditLog.action, Object.keys(HISTORY_ACTION)),
        gte(auditLog.createdAt, row.pod.createdAt),
        or(eq(auditLog.userId, row.pod.userId), eq(auditLog.action, 'takedown')),
      ),
    )
    .orderBy(asc(auditLog.createdAt), asc(auditLog.id));
  const shared = status === 'taken-down' ? [] : ((await sharedTxtByPod(deps.db, [row.pod.id], clock(deps))).get(row.pod.id) ?? []);
  const owner = await accountLogin(deps.db, row.pod.userId, row.owner);
  const takenDown = status === 'taken-down';
  return {
    name: row.pod.name,
    owner: maskLogin(owner.login),
    ownerProvider: owner.provider ?? 'github',
    status,
    records: takenDown ? {} : row.pod.records,
    claimedAt: row.pod.createdAt.toISOString(),
    lastScan: takenDown || status === 'reserved' ? null : publicScan(row.pod.lastScan),
    history: events.map((e) => ({ action: HISTORY_ACTION[e.action as keyof typeof HISTORY_ACTION], at: e.at.toISOString(), by: e.action === 'takedown' ? 'Podu' : maskActor(e.actor) })),
    verification: shared.map(({ name, value }) => ({ name, value })),
  };
}
