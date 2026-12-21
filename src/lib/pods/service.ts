import { and, count, eq, gte, inArray, isNull, notInArray, sql, type SQL } from 'drizzle-orm';
import type { Db } from '@/db/client';
import type { ProviderId } from '@/lib/auth/provider-ids';
import { isUniqueViolation } from '@/db/errors';
import { githubLogin } from '@/lib/account/sign-ins';
import { isPrelaunch } from '@/lib/launch';
import { auditLog, pods, reservedNames, users } from '@/db/schema';
import { DnsError, type DnsProvider } from '@/lib/dns/types';
import { notifyUser } from '@/lib/mail/notify';
import { podLive, podReserved } from '@/lib/mail/templates';
import type { Mailer } from '@/lib/mail/types';
import { LIMITS, PERMANENT_DNS_ERROR, RESERVE_DAYS } from './constants';
import { buildOverrides, classifyName, type Overrides } from './policy';
import { takenMessage } from './taken';
import { buildRecords, buildUnpointedRecords, isPointing, resolveEdit, toRecordSets, validateRecords, type BuildOptions, type ClaimTarget, type PodEdit, type PodRecords, type TxtContext } from './records';
import { pointHost } from './recognise-host';
import { removePodSharedTxt } from './shared-sync';
import { ddnsEligible, dropDdnsToken } from './ddns-token';

/** `desk`: Podu Desk delivery overrides for tests (src/lib/desk/outbox.ts); production uses global fetch and 5 s. */
export type DeskOptions = { fetchImpl?: typeof fetch; timeoutMs?: number };
export type Deps = {
  db: Db;
  dns: DnsProvider;
  now?: () => Date;
  reservedCacheMs?: number;
  isUnsafeTarget?: (target: string) => Promise<boolean>;
  mailer?: Mailer;
  desk?: DeskOptions;
};
export type SessionUser = { id: number; login: string };
/**
 * The signed-in user as the session gives it: the Podu user id (always from the database at sign-in) plus the exact
 * provider account they signed in with. Admin checks use the provider account, never the user id.
 */
export type SignedInUser = SessionUser & { provider: ProviderId; providerAccountId: string };
/** `retryAfter` (whole seconds) only on a 429, for the route's Retry-After header. */
export type ServiceError = { ok: false; status: 400 | 403 | 404 | 409 | 429; error: string; retryAfter?: number };
export { LIMITS, PERMANENT_DNS_ERROR, RESERVE_DAYS };

/**
 * The user's pod limit: the personal one set by the owner, or the default (lower during early access, PRELAUNCH=1).
 * A lower limit never removes pods.
 */
export function effectivePodLimit(u: { podLimit: number | null }): number {
  return u.podLimit ?? (isPrelaunch() ? LIMITS.earlyAccessPods : LIMITS.podsPerUser);
}

/** The effective limit for GET /api/pods and signed-in copy. An unknown user reads as the default. */
export async function podLimitFor(deps: Pick<Deps, 'db'>, userId: number): Promise<number> {
  const [u] = await deps.db.select({ podLimit: users.podLimit }).from(users).where(eq(users.id, userId));
  return effectivePodLimit(u ?? { podLimit: null });
}

/** The effective limit and whether it is a personal one set by an admin (My Pods shows a note). Never the reason. */
export async function podLimitInfo(deps: Pick<Deps, 'db'>, userId: number): Promise<{ limit: number; personal: boolean }> {
  const [u] = await deps.db.select({ podLimit: users.podLimit }).from(users).where(eq(users.id, userId));
  const podLimit = u?.podLimit ?? null;
  return { limit: effectivePodLimit({ podLimit }), personal: podLimit !== null };
}

export function limitMessage(limit: number): string {
  if (limit <= 0) return "Your account can't claim pods right now. Contact support@podu.dev.";
  if (limit === 1) return "You've used your 1 pod. Delete it to claim another.";
  return `You've used all ${limit} pods. Delete one to claim another.`;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MUTATING = ['claim', 'update', 'delete'];
const err = (status: ServiceError['status'], error: string): ServiceError => ({ ok: false, status, error });
export const TAKEN_DOWN = "This pod was taken down. Contact abuse@podu.dev.";
const BANNED_CHANGE = "Your account can't change pods.";
export const LOCKED = ['suspended', 'deleting'];
const NOT_FOUND = err(404, 'Pod not found.');
export const DNS_REFUSED = "That name can't be used right now. Try another.";
/** A refused write whose records were already replaced by a later write: nothing is rolled back. */
export const EDIT_SUPERSEDED = 'This pod changed while you were editing. Reload and try again.';
export const BEING_DELETED = 'This pod is being deleted.';
export const normName = (n: string) => n.trim().toLowerCase();
const clock = (d: Deps) => (d.now ?? (() => new Date()))();
const actorOf = (u: SessionUser) => '@' + u.login;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Writer = Db | Tx;

// SQLSTATE 23505 on the pods name constraint. If the driver error carries no constraint name, code alone counts.
const isNameTaken = (e: unknown): boolean => isUniqueViolation(e, 'pods_name_unique');

// `actor` defaults to the signed-in user ('@login'); automatic IP updates write 'ddns' for the pod's owner.
function audit(w: Writer, now: Date, u: SessionUser, action: string, podName: string, before: unknown, after: unknown, actor = actorOf(u)) {
  return w.insert(auditLog).values({ userId: u.id, actor, action, podName, before, after, createdAt: now });
}

/** Ban and sign-in account-age checks shared by claims and name requests. */
export async function guardUser(deps: Deps, user: SessionUser): Promise<ServiceError | null> {
  const [u] = await deps.db.select().from(users).where(eq(users.id, user.id));
  if (!u || u.bannedAt) return err(403, "Your account can't claim pods.");
  const eligible = new Date(u.ghCreatedAt.getTime() + LIMITS.minAccountAgeDays * DAY_MS);
  if (eligible > clock(deps)) {
    return err(403, `Your GitHub or GitLab account needs to be ${LIMITS.minAccountAgeDays} days old. You can claim from ${eligible.toISOString().slice(0, 10)}.`);
  }
  return null;
}

/** Which audit actions count toward an hourly limit, and how many are allowed. Pod changes by default. */
export type ChangeLimit = { actions: string[]; perHour: number };
const POD_CHANGES: ChangeLimit = { actions: MUTATING, perHour: LIMITS.changesPerHour };

export async function rateLimited(tx: Writer, deps: Deps, user: SessionUser, limit: ChangeLimit = POD_CHANGES): Promise<ServiceError | null> {
  const since = new Date(clock(deps).getTime() - HOUR_MS);
  const rows = await tx
    .select({ at: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.userId, user.id), inArray(auditLog.action, limit.actions), gte(auditLog.createdAt, since)))
    .orderBy(auditLog.createdAt);
  if (rows.length < limit.perHour) return null;
  // The window frees a slot once the oldest counted change is an hour old.
  const free = new Date(rows[rows.length - limit.perHour].at.getTime() + HOUR_MS);
  const retryAfter = Math.max(1, Math.ceil((free.getTime() - clock(deps).getTime()) / 1000));
  return { ...err(429, `Too many changes in the last hour. Try again at ${free.toISOString().slice(11, 16)} UTC.`), retryAfter };
}

/**
 * Runs `body` in one transaction that first locks the user row, re-reads the ban flag and applies the hourly
 * rate limit. The body writes the change's own audit row inside the same lock, so parallel requests by one
 * user can't all pass the count. A claim that is later rolled back still counts toward the limit on purpose.
 */
export async function lockedChange<T>(
  deps: Deps,
  user: SessionUser,
  banMsg: string,
  body: (tx: Tx, locked: { podLimit: number | null }) => Promise<T | ServiceError>,
  limit: ChangeLimit = POD_CHANGES,
): Promise<T | ServiceError> {
  return deps.db.transaction(async (tx) => {
    const [u] = await tx.select({ bannedAt: users.bannedAt, podLimit: users.podLimit }).from(users).where(eq(users.id, user.id)).for('update');
    if (!u || u.bannedAt) return err(403, banMsg);
    const limited = await rateLimited(tx, deps, user, limit);
    return limited ?? body(tx, u);
  });
}

type NameProblem = { status: 'invalid' | 'reserved' | 'request'; message: string };

const OVERRIDES_CACHE_MS = 60_000;
const overridesCache = new WeakMap<Db, { at: number; overrides: Overrides }>();

// The code list is in memory. Only the owner's overrides come from reserved_names: read at most once per 60 s
// per instance (an empty table is cached too); reservedCacheMs: 0 bypasses the cache.
async function loadOverrides(deps: Deps): Promise<Overrides> {
  const ttl = deps.reservedCacheMs ?? OVERRIDES_CACHE_MS;
  const nowMs = clock(deps).getTime();
  const hit = overridesCache.get(deps.db);
  if (ttl > 0 && hit && nowMs - hit.at < ttl) return hit.overrides;
  const overrides = buildOverrides(await deps.db.select().from(reservedNames));
  overridesCache.set(deps.db, { at: nowMs, overrides });
  return overrides;
}

async function nameProblem(deps: Deps, name: string): Promise<NameProblem | null> {
  const v = classifyName(name, await loadOverrides(deps));
  if (v.kind === 'ok') return null;
  return { status: v.kind === 'blocked' ? 'reserved' : v.kind, message: v.message };
}

/** Builds and validates the records for a claim target, then checks Safe Browsing. Shared with name requests. */
export async function checkTarget(deps: Deps, input: ClaimTarget, opts: BuildOptions = {}): Promise<{ records: PodRecords } | ServiceError> {
  const built = buildRecords(input, opts);
  if (!built.ok) return err(400, built.error);
  const unsafe = await unsafeTarget(deps, built.records);
  if (unsafe) return unsafe;
  // buildRecords returns a null-prototype object; drizzle needs a plain one.
  return { records: { ...built.records } };
}

/** Safe Browsing checks where the pod points (its CNAME, or each A address), never MX or TXT values. */
async function unsafeTarget(deps: Deps, records: PodRecords): Promise<ServiceError | null> {
  const at = records['@'];
  const targets = at.CNAME !== undefined ? [at.CNAME] : (at.A ?? []);
  for (const target of targets) {
    if (deps.isUnsafeTarget && (await deps.isUnsafeTarget(target))) {
      return err(400, "We can't point a pod at that address. It's flagged by Google Safe Browsing.");
    }
  }
  return null;
}

// 'ok' on success, the DnsError when the provider failed, anything else propagates. Shared with the cron sync.
export async function applyDns(deps: Deps, id: number, name: string, records: PodRecords): Promise<'ok' | DnsError> {
  try {
    await deps.dns.applyPod(id, name, toRecordSets(name, records));
    return 'ok';
  } catch (e) {
    if (e instanceof DnsError) return e;
    throw e;
  }
}

const FRESH_SCAN = { brokenSince: null, unresolvedSince: null, inactiveWarnedAt: null };
export const dnsErrorText = (e: DnsError): string => (e.retryable ? e.message : PERMANENT_DNS_ERROR + e.message);

// Never overwrites a suspended or deleting pod. Returns null when the pod was locked meanwhile (or `onlyIf` failed:
// the cron sync passes "records unchanged since I read them" so a stale retry never settles an owner's newer edit).
// `freshStart` (a successful owner edit) also clears the scan's dates: the next scan judges the new target afresh.
export async function settle(deps: Deps, id: number, outcome: 'ok' | DnsError, onlyIf?: SQL, freshStart = false): Promise<'active' | 'pending' | null> {
  const now = clock(deps);
  const fresh = freshStart ? FRESH_SCAN : {};
  const set = outcome === 'ok'
    ? { status: 'active', dnsSyncedAt: now, dnsError: null, updatedAt: now, ...fresh }
    : { status: 'pending', dnsError: dnsErrorText(outcome), updatedAt: now };
  const rows = await deps.db.update(pods).set(set).where(and(eq(pods.id, id), notInArray(pods.status, LOCKED), onlyIf)).returning({ id: pods.id });
  return rows.length ? (outcome === 'ok' ? 'active' : 'pending') : null;
}

/**
 * settle for a pod that may never have been live. `first` is true only for the write that sets dns_synced_at for the
 * first time (nothing ever clears it), so at most one caller per pod sees it, even when two settles race.
 */
export async function settleFirst(deps: Deps, id: number, outcome: 'ok' | DnsError, onlyIf?: SQL, freshStart = false): Promise<{ status: 'active' | 'pending' | null; first: boolean }> {
  if (outcome === 'ok' && (await settle(deps, id, 'ok', and(isNull(pods.dnsSyncedAt), onlyIf), freshStart)) === 'active') return { status: 'active', first: true };
  return { status: await settle(deps, id, outcome, onlyIf, freshStart), first: false };
}

/** "pod live": mails the owner (when they have an address). Call after the commit; never throws on a send. */
export async function announceLive(deps: Deps, podId: number): Promise<void> {
  const [p] = await deps.db.select({ name: pods.name, email: users.email }).from(pods).innerJoin(users, eq(users.id, pods.userId)).where(eq(pods.id, podId));
  if (p) await notifyUser(deps, p.email, podLive(p.name));
}

// Best-effort removal of every set tagged with this pod id; a DnsError is left for the sync cron.
async function dropDns(deps: Deps, id: number): Promise<void> {
  try {
    await deps.dns.deletePod(id);
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
  }
}

// The pod was taken down (or is being deleted) while we worked: remove what we wrote, leave the rest to cron.
async function lostRace(deps: Deps, id: number): Promise<ServiceError> {
  await dropDns(deps, id);
  return lockedError(deps.db, id);
}

/** The pod's MX list as JSON text for a jsonb comparison, or null when it has none. */
const mxJson = (r: PodRecords): string | null => (r['@']?.MX ? JSON.stringify(r['@'].MX) : null);

// A guarded edit wrote nothing: the pod was locked meanwhile, or its MX records changed under the edit (an approval).
async function editRaced(w: Writer, id: number): Promise<ServiceError> {
  const [p] = await w.select({ status: pods.status }).from(pods).where(eq(pods.id, id));
  return p && !LOCKED.includes(p.status) ? err(409, 'Your email (MX) records changed while you were editing. Reload and try again.') : lockedError(w, id);
}

async function lockedError(w: Writer, id: number): Promise<ServiceError> {
  const [p] = await w.select({ status: pods.status }).from(pods).where(eq(pods.id, id));
  return p?.status === 'deleting' ? err(409, BEING_DELETED) : p ? err(403, TAKEN_DOWN) : NOT_FOUND;
}

/** The end of a new pod's pointing clock: RESERVE_DAYS from `now`. */
export const reserveUntil = (now: Date): Date => new Date(now.getTime() + RESERVE_DAYS * DAY_MS);

/** The audit `after` of a claim (an owner's claim or an approved name request). */
export const reservedAudit = (reservedUntil: Date) => ({ status: 'reserved', reservedUntil: reservedUntil.toISOString() });

async function insertReserved(deps: Deps, user: SessionUser, name: string): Promise<{ reservedUntil: Date } | ServiceError> {
  try {
    return await lockedChange(deps, user, "Your account can't claim pods.", async (tx, locked) => {
      // The limit is read under the same user-row lock as the count, so parallel claims at the limit give one success.
      // Reserved pods count like any other.
      const limit = effectivePodLimit(locked);
      const [{ n }] = await tx.select({ n: count() }).from(pods).where(eq(pods.userId, user.id));
      if (n >= limit) return err(403, limitMessage(limit));
      const now = clock(deps);
      const reservedUntil = reserveUntil(now);
      await tx.insert(pods).values({ name, userId: user.id, host: null, records: {}, status: 'reserved', reservedUntil, createdAt: now, updatedAt: now });
      await audit(tx, now, user, 'claim', name, null, reservedAudit(reservedUntil));
      return { reservedUntil };
    });
  } catch (e) {
    if (isNameTaken(e)) return err(409, takenMessage(name));
    throw e;
  }
}

/** What the name checker says. Every status except `free` carries the message to show. */
export type NameCheck = { status: 'free' } | { status: 'taken' | 'reserved' | 'invalid' | 'request'; message: string };

export async function checkName(deps: Deps, name: string): Promise<NameCheck> {
  const n = normName(name);
  const problem = await nameProblem(deps, n);
  if (problem && problem.status !== 'request') return problem;
  // A request-only name that already has a pod (granted earlier) reads as taken, not as requestable.
  const [p] = await deps.db.select({ id: pods.id }).from(pods).where(eq(pods.name, n));
  return p ? { status: 'taken', message: 'Taken.' } : (problem ?? { status: 'free' });
}

/**
 * Claim: the name only. The pod is reserved for the user at once, with no DNS, until it is pointed
 * from its pod page (updatePod); not pointed within RESERVE_DAYS days, it is released. Every user and name guard of a
 * claim applies; request-only names answer 403 (they go through a name request).
 */
export async function claimPod(
  deps: Deps,
  user: SessionUser,
  input: { name: string },
): Promise<{ ok: true; status: 'reserved'; pod: { name: string; reservedUntil: Date } } | ServiceError> {
  const name = normName(input.name);
  const blocked = (await guardUser(deps, user)) ?? (await rateLimited(deps.db, deps, user));
  if (blocked) return blocked;
  const problem = await nameProblem(deps, name);
  if (problem) return err(problem.status === 'request' ? 403 : 400, problem.message);
  const ins = await insertReserved(deps, user, name);
  if ('ok' in ins) return ins;
  // After the commit; never fails the claim (notifyUser logs a failed send).
  const [u] = await deps.db.select({ email: users.email }).from(users).where(eq(users.id, user.id));
  await notifyUser(deps, u?.email, podReserved(name, ins.reservedUntil));
  return { ok: true, status: 'reserved', pod: { name, reservedUntil: ins.reservedUntil } };
}

/** The pod row named `name` (already normalised) if `user` owns it, else null (no such pod and another's look the same). */
export async function ownedPod(deps: Deps, user: SessionUser, name: string) {
  const [p] = await deps.db.select().from(pods).where(eq(pods.name, name));
  return p && p.userId === user.id ? p : null;
}

type PodRow = typeof pods.$inferSelect;
const NEEDS_TARGET = err(400, 'Choose where the pod points.');
/** The pod name's own target: its CNAME, or its A values in any order ('' when it has neither). */
const targetKey = (records: PodRecords): string => {
  const at = records['@'];
  return JSON.stringify([at?.CNAME ?? null, [...(at?.A ?? [])].sort()]);
};

/**
 * An edit retargets a pod that was already pointed when the CNAME or A values at the pod name change (TXT, MX and
 * other names don't count). The scan then checks the pod again and treats it as new for a week.
 */
const retargets = (pod: PodRow, records: PodRecords): boolean =>
  (pod.pointedAt !== null || (pod.host !== null && pod.status !== 'reserved')) && targetKey(pod.records) !== targetKey(records);

/** The first CNAME or A stops the pointing clock for good; a later edit keeps the first pointed_at. */
export const pointedNow = (now: Date) => ({ pointedAt: sql`coalesce(${pods.pointedAt}, ${now.toISOString()}::timestamptz)`, reservedUntil: null, reminder7At: null, reminder1At: null });

/**
 * An owner's edit. With host and target it points the pod (status pending until DNS settles, then active); on a
 * reserved pod that first pointing also stops the clock. Without them, only a reserved pod may be edited: its `_x` TXT
 * names change and it stays reserved (editReserved).
 */
export async function updatePod(deps: Deps, user: SessionUser, name: string, input: PodEdit): Promise<{ ok: true; status: 'active' | 'pending' | 'reserved' } | ServiceError> {
  const n = normName(name);
  const pod = await ownedPod(deps, user, n);
  if (!pod) return NOT_FOUND;
  if (pod.status === 'suspended') return err(403, TAKEN_DOWN);
  if (pod.status === 'deleting') return err(409, BEING_DELETED);
  if (!isPointing(input) && pod.status !== 'reserved') return NEEDS_TARGET;
  // Cheap unlocked pre-check; lockedChange re-checks under the user lock.
  const limitedEarly = await rateLimited(deps.db, deps, user);
  if (limitedEarly) return limitedEarly;
  return isPointing(input) ? pointPod(deps, user, pod, input) : editReserved(deps, user, pod, input);
}

/** What turns TXT presets into record names: the pod, and the user's GitHub login for GitHub Pages ('' without one). */
async function txtContext(deps: Deps, user: SessionUser, podName: string): Promise<TxtContext> {
  return { login: await githubLogin(deps.db, user.id, user.login), podName };
}

async function pointPod(deps: Deps, user: SessionUser, pod: PodRow, sent: ClaimTarget): Promise<{ ok: true; status: 'active' | 'pending' } | ServiceError> {
  const n = pod.name;
  // The client's host only says A or CNAME; the stored host comes from the target.
  const input: ClaimTarget = { ...sent, host: pointHost(sent) };
  // An omitted `mx` keeps the pod's approved MX records, [] removes them together with SPF, DMARC and DKIM, anything
  // else is refused (resolveEdit).
  const edit = resolveEdit(input, pod.records['@']?.MX ?? [], await txtContext(deps, user, n), pod.records);
  if (!edit.ok) return err(400, edit.error);
  const checked = await checkTarget(deps, edit.target, edit.opts);
  if ('ok' in checked) return checked;
  // Same target as now (a TXT or MX-only save): keep the stored host, so an old card id is not relabelled and the
  // activity doesn't say the pod was repointed.
  const sameTarget = pod.host !== null && pod.host !== 'ns' && targetKey(pod.records) === targetKey(checked.records);
  const after = { host: sameTarget ? pod.host : input.host, records: checked.records };
  // A kept MX list must still be the one read above: an MX approval that landed meanwhile is not silently undone.
  const mxSame = input.mx === undefined ? sql`${pods.records}->'@'->'MX' is not distinct from ${mxJson(pod.records)}::jsonb` : undefined;
  return commitPoint(deps, user, pod, { after, guard: mxSame });
}

// Every write that sets a pod's records takes the next number (owner edits, automatic IP updates, MX and NS approvals);
// a refused write restores only while the row still has its number.
export const nextSeq = sql`${pods.pointSeq} + 1`;

/**
 * Hooks for a pointing write made by automatic IP updates: `check` runs first under the user lock (it may refuse),
 * `saved` runs after the pod row is written, in the same transaction. `actor` names the writer in the audit log.
 */
export type PointHooks = { actor?: string; check?: (tx: Tx) => Promise<ServiceError | null>; saved?: (tx: Tx) => Promise<void> };
type PointWrite = PointHooks & { after: { host: string | null; records: PodRecords }; guard?: SQL };

/**
 * Writes a checked pointing change: the pod row (pending), its audit row and the hourly limit under the user lock, then
 * DNS, then settles. Shared by an owner's edit and automatic IP updates, so both follow the same rules. A pod that is no
 * longer a single-A pod loses its automatic update token in the same transaction.
 */
async function commitPoint(deps: Deps, user: SessionUser, pod: PodRow, w: PointWrite): Promise<{ ok: true; status: 'active' | 'pending' } | ServiceError> {
  const n = pod.name;
  const before = { host: pod.host, records: pod.records };
  const { after } = w;
  // Mark "not yet applied" until DNS succeeds; the conditional write loses to a takedown or delete.
  let seq = 0; // this write's point_seq, set when the row is written
  const saved = await lockedChange(deps, user, BANNED_CHANGE, async (tx) => {
    const refused = w.check ? await w.check(tx) : null;
    if (refused) return refused;
    // A new target starts afresh: the scan's dates belonged to the old one (restored below if DNS refuses the edit).
    const retargeted = retargets(pod, after.records) ? { retargetedAt: clock(deps) } : {};
    const rows = await tx.update(pods).set({ ...after, status: 'pending', dnsError: null, ...FRESH_SCAN, ...pointedNow(clock(deps)), ...retargeted, pointSeq: nextSeq, updatedAt: clock(deps) })
      .where(and(eq(pods.id, pod.id), notInArray(pods.status, LOCKED), w.guard)).returning({ id: pods.id, seq: pods.pointSeq });
    if (!rows.length) return editRaced(tx, pod.id); // inside the tx: only tx may be queried
    seq = rows[0].seq;
    if (!ddnsEligible(after.records)) await dropDdnsToken(tx, pod.id);
    if (w.saved) await w.saved(tx);
    await audit(tx, clock(deps), user, 'update', n, before, after, w.actor);
    return { ok: true as const };
  });
  if (!saved.ok) return saved;
  const outcome = await applyDns(deps, pod.id, n, after.records);
  if (outcome !== 'ok' && !outcome.retryable) {
    // DNS may be half-changed: restore the old records so the sync cron re-applies them (dns_error set, retryable).
    // A reserved pod goes back to reserved with its clock, as if the pointing never happened.
    const scanDates = { brokenSince: pod.brokenSince, unresolvedSince: pod.unresolvedSince, inactiveWarnedAt: pod.inactiveWarnedAt };
    const clockState = { pointedAt: pod.pointedAt, retargetedAt: pod.retargetedAt, reservedUntil: pod.reservedUntil, reminder7At: pod.reminder7At, reminder1At: pod.reminder1At };
    const status = pod.status === 'reserved' ? 'reserved' : 'pending';
    // Only while the row still holds this write: a later edit or update that landed meanwhile is never undone, even
    // one that saved the same records (point_seq moved on). The records check also covers writers that do not count.
    const stillOurs = and(eq(pods.pointSeq, seq), sql`${pods.records} is not distinct from ${JSON.stringify(after.records)}::jsonb`);
    const restored = await deps.db.update(pods).set({ ...before, ...scanDates, ...clockState, status, dnsError: outcome.message, updatedAt: clock(deps) })
      .where(and(eq(pods.id, pod.id), notInArray(pods.status, LOCKED), stillOurs)).returning({ id: pods.id });
    await audit(deps.db, clock(deps), user, 'update_failed', n, before, { ...after, error: outcome.message }, w.actor);
    if (restored.length) return err(409, DNS_REFUSED);
    const [now] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
    if (!now || LOCKED.includes(now.status)) return lostRace(deps, pod.id);
    await repairAfterSupersede(deps, pod.id);
    return err(409, EDIT_SUPERSEDED);
  }
  // A reserved pod's first pointing is its first activation: "pod live", once.
  const { status, first } = await settleFirst(deps, pod.id, outcome, undefined, true);
  if (!status) return lostRace(deps, pod.id);
  if (first) await announceLive(deps, pod.id);
  return { ok: true, status };
}

/**
 * Automatic IP update: the pod's single A record becomes `ip`, everything else on the pod stays. The same rules as an
 * owner's edit apply (public unicast IPv4, Safe Browsing, the hourly change limit shared with manual edits, the DNS
 * journal, the audit log, retargeted_at). The write only lands while the pod's records are still the ones read, so an
 * owner's edit meanwhile is never undone. `owner` is the pod's owner (the lock and the hourly limit are theirs).
 */
export async function repointAddress(deps: Deps, owner: SessionUser, pod: PodRow, ip: string, hooks: PointHooks): Promise<{ ok: true; status: 'active' | 'pending' } | ServiceError> {
  if (LOCKED.includes(pod.status)) return lockedError(deps.db, pod.id);
  if (!ddnsEligible(pod.records)) return err(409, 'Automatic updates need exactly one A record on the pod.');
  const records: PodRecords = { ...pod.records, '@': { ...pod.records['@'], A: [ip] } };
  const valid = validateRecords(records);
  if (!valid.ok) return err(400, valid.error);
  const unsafe = await unsafeTarget(deps, records);
  if (unsafe) return unsafe;
  const unchanged = sql`${pods.records} = ${JSON.stringify(pod.records)}::jsonb`;
  return commitPoint(deps, owner, pod, { after: { host: pod.host, records }, guard: unchanged, ...hooks });
}

/**
 * A reserved pod's `_x` TXT names (verification before pointing). It stays reserved and its clock
 * runs on. The TXT is written through the normal journal path; a retryable failure leaves dns_error for the sync,
 * which retries reserved pods with one. dns_synced_at is never set here: it marks the pod's first activation.
 */
async function editReserved(deps: Deps, user: SessionUser, pod: PodRow, input: PodEdit): Promise<{ ok: true; status: 'reserved' } | ServiceError> {
  const built = buildUnpointedRecords(input, await txtContext(deps, user, pod.name));
  if (!built.ok) return err(400, built.error);
  const records = built.records;
  const reserved = and(eq(pods.id, pod.id), eq(pods.status, 'reserved'));
  let seq = 0; // this write's point_seq, set when the row is written
  const saved = await lockedChange(deps, user, BANNED_CHANGE, async (tx) => {
    const rows = await tx.update(pods).set({ records, dnsError: null, pointSeq: nextSeq, updatedAt: clock(deps) }).where(reserved).returning({ id: pods.id, seq: pods.pointSeq });
    if (!rows.length) return changedMeanwhile(tx, pod.id);
    seq = rows[0].seq;
    await audit(tx, clock(deps), user, 'update', pod.name, { records: pod.records }, { records });
    return { ok: true as const };
  });
  if (!saved.ok) return saved;
  const outcome = await applyDns(deps, pod.id, pod.name, records);
  // Only while it is still reserved with these records: a pointing edit that landed meanwhile owns the row.
  const same = and(reserved, sql`${pods.records} = ${JSON.stringify(records)}::jsonb`);
  if (outcome !== 'ok' && !outcome.retryable) {
    // DNS may be half-changed: restore the old records with dns_error so the sync re-applies them.
    // A later save of the same records moved point_seq on: it owns the row and is never undone.
    const restored = await deps.db.update(pods).set({ records: pod.records, dnsError: outcome.message, updatedAt: clock(deps) })
      .where(and(same, eq(pods.pointSeq, seq))).returning({ id: pods.id });
    await audit(deps.db, clock(deps), user, 'update_failed', pod.name, { records: pod.records }, { records, error: outcome.message });
    if (restored.length) return err(409, DNS_REFUSED);
    const [now] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
    if (now && !LOCKED.includes(now.status)) await repairAfterSupersede(deps, pod.id);
    return afterReservedRace(deps, pod.id);
  }
  const rows = await deps.db.update(pods).set({ dnsError: outcome === 'ok' ? null : dnsErrorText(outcome) }).where(same).returning({ id: pods.id });
  return rows.length ? { ok: true, status: 'reserved' } : afterReservedRace(deps, pod.id);
}

/**
 * A refused write found a later save owning the row, so it restored nothing. Its refused provider call may still have
 * changed part of the pod's DNS after the later save applied, so the pod's current records are applied again (the
 * same repair the sync makes after a lost retry). Should that apply fail, the pod is marked for the sync to retry,
 * only while it still holds what was applied. When another save lands during the repair, the repair runs again for
 * it (at most three times), so the last records applied are the row's. Best effort: never throws on a DNS error.
 */
async function repairAfterSupersede(deps: Deps, id: number): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const [cur] = await deps.db.select({ name: pods.name, records: pods.records, status: pods.status, seq: pods.pointSeq }).from(pods).where(eq(pods.id, id));
    if (!cur || LOCKED.includes(cur.status)) return;
    const outcome = await applyDns(deps, id, cur.name, cur.records);
    const held = and(eq(pods.id, id), notInArray(pods.status, LOCKED), eq(pods.pointSeq, cur.seq), sql`${pods.records} = ${JSON.stringify(cur.records)}::jsonb`);
    if (outcome !== 'ok') {
      // A pending pod with a dns_error, or a reserved one, is what the sync retries.
      const pending = cur.status === 'reserved' ? {} : { status: 'pending' };
      await deps.db.update(pods).set({ ...pending, dnsError: dnsErrorText(outcome), updatedAt: clock(deps) }).where(held);
      return;
    }
    const [after] = await deps.db.select({ seq: pods.pointSeq }).from(pods).where(eq(pods.id, id));
    if (!after || after.seq === cur.seq) return;
  }
}

// The reserved pod changed under the edit: taken down or released (locked), or pointed by another request.
async function changedMeanwhile(w: Writer, id: number): Promise<ServiceError> {
  const [p] = await w.select({ status: pods.status }).from(pods).where(eq(pods.id, id));
  return p && !LOCKED.includes(p.status) ? err(409, EDIT_SUPERSEDED) : lockedError(w, id);
}

// After the DNS write the row was no longer ours to settle: if it is locked meanwhile, remove what we wrote.
async function afterReservedRace(deps: Deps, id: number): Promise<{ ok: true; status: 'reserved' } | ServiceError> {
  const [p] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, id));
  if (!p || LOCKED.includes(p.status)) return lostRace(deps, id);
  return err(409, EDIT_SUPERSEDED);
}

/** A reserved pod that never had a record written: no records and no failed write waiting for the sync. */
export const unpublished = (p: PodRow): boolean => p.status === 'reserved' && Object.keys(p.records).length === 0 && p.dnsError === null;

// The delete lost to a takedown: correct the audit trail, which already says 'delete'. A row that is already gone was
// finished by the sync (it picks up `deleting` pods, this one included, and removes the row only after its DNS removal):
// the delete succeeded.
async function deleteLost(deps: Deps, user: SessionUser, name: string, id: number): Promise<{ ok: true; status: 'deleted' } | ServiceError> {
  const [p] = await deps.db.select({ id: pods.id }).from(pods).where(eq(pods.id, id));
  if (!p) return { ok: true, status: 'deleted' };
  await audit(deps.db, clock(deps), user, 'delete_failed', name, null, { reason: 'taken down during delete' });
  return lockedError(deps.db, id);
}

/**
 * deleted: DNS and row gone. deleting: the DNS removal failed and is left to the sync cron (202).
 * Like the cron release, the pod is locked and moved to `deleting` together with its audit row, and whether anything
 * is in DNS is decided on that locked row: a pointing or TXT edit that landed after the first read is seen (and its
 * records removed), and one that comes later loses to `deleting` (or removes what it wrote, lostRace).
 */
export async function deletePod(deps: Deps, user: SessionUser, name: string): Promise<{ ok: true; status: 'deleted' | 'deleting' } | ServiceError> {
  const n = normName(name);
  const pod = await ownedPod(deps, user, n);
  if (!pod) return NOT_FOUND;
  if (pod.status === 'suspended') return err(403, TAKEN_DOWN);
  const limitedEarly = await rateLimited(deps.db, deps, user);
  if (limitedEarly) return limitedEarly;
  const claimed = await lockedChange(deps, user, BANNED_CHANGE, async (tx) => {
    const [row] = await tx.select().from(pods).where(and(eq(pods.id, pod.id), eq(pods.userId, user.id))).for('update');
    if (!row) return NOT_FOUND;
    if (row.status === 'suspended') return err(403, TAKEN_DOWN);
    await tx.update(pods).set({ status: 'deleting', dnsError: null, updatedAt: clock(deps) }).where(eq(pods.id, pod.id));
    await dropDdnsToken(tx, pod.id);
    await audit(tx, clock(deps), user, 'delete', n, { host: row.host, records: row.records, status: row.status }, null);
    return { ok: true as const, row };
  });
  if (!claimed.ok) return claimed;
  const isDeleting = and(eq(pods.id, pod.id), eq(pods.status, 'deleting'));
  // The pod's shared verification values (`_vercel`) go first: the row cascade would hide which sets to rewrite.
  await removePodSharedTxt(deps, pod.id);
  try {
    // A reserved pod with no records and no DNS write left to finish (as locked above) has nothing in DNS: no provider call.
    if (!unpublished(claimed.row)) await deps.dns.deletePod(pod.id);
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
    // Keep the row so the sync cron can finish the DNS removal.
    const rows = await deps.db.update(pods).set({ dnsError: e.message, updatedAt: clock(deps) }).where(isDeleting).returning({ id: pods.id });
    return rows.length ? { ok: true, status: 'deleting' } : deleteLost(deps, user, n, pod.id);
  }
  const gone = await deps.db.delete(pods).where(isDeleting).returning({ id: pods.id });
  return gone.length ? { ok: true, status: 'deleted' } : deleteLost(deps, user, n, pod.id);
}
