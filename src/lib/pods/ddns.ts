/**
 * Automatic IP updates for single-A pods (home servers whose address changes). The owner makes a token on the pod page;
 * a router (DynDNS2, /nic/update) or a script (/api/ddns) sends it with the new address. The token moves only that pod's
 * A record, through the same write path as an owner's edit (repointAddress). Answers are DynDNS2 words so routers
 * understand them. A bad token, another pod's name, a pod that is taken down, being released, not a single-A pod, or
 * whose owner is banned all answer `badauth`: nothing tells whether a pod exists.
 */
import { and, eq } from 'drizzle-orm';
import ipaddr from 'ipaddr.js';
import { auditLog, podDdnsTokens, pods, users } from '@/db/schema';
import { hit, userScopeKey } from '@/lib/security/rate-limit';
import { DDNS_TOKEN_RE, ddnsEligible, hashDdnsToken, newDdnsToken, sameHash } from './ddns-token';
import { BEING_DELETED, DNS_REFUSED, EDIT_SUPERSEDED, LOCKED, normName, ownedPod, repointAddress, TAKEN_DOWN, type Deps, type ServiceError, type SessionUser, type Tx } from './service';
import { looksIpv6, validatePublicIp } from './validate';

const MINUTE_MS = 60_000;
/** At most one address change per token every this many minutes; more answers `abuse`. */
export const DDNS_WRITE_MINUTES = 5;
/** At most this many calls per token per hour (changes or not); more answers `abuse`. */
export const DDNS_CALLS_PER_HOUR = 60;

const clock = (d: Deps) => (d.now ?? (() => new Date()))();
const err = (status: ServiceError['status'], error: string): ServiceError => ({ ok: false, status, error });

export const DDNS_NEEDS_ONE_A = 'Automatic updates need exactly one A record. Point the pod at one IPv4 address first.';

/** What the pod page shows: whether a token exists, and when it was made and last used. Never the token. */
export type DdnsStatus = { enabled: boolean; createdAt: string | null; lastUsedAt: string | null };

export async function ddnsStatus(deps: Pick<Deps, 'db'>, podId: number): Promise<DdnsStatus> {
  const [t] = await deps.db.select({ createdAt: podDdnsTokens.createdAt, lastUsedAt: podDdnsTokens.lastUsedAt }).from(podDdnsTokens).where(eq(podDdnsTokens.podId, podId));
  return t ? { enabled: true, createdAt: t.createdAt.toISOString(), lastUsedAt: t.lastUsedAt?.toISOString() ?? null } : { enabled: false, createdAt: null, lastUsedAt: null };
}

const audit = (tx: Tx, now: Date, user: SessionUser, action: string, podName: string) =>
  tx.insert(auditLog).values({ userId: user.id, actor: '@' + user.login, action, podName, before: null, after: null, createdAt: now });

/**
 * Creates the pod's token, or replaces it (Regenerate): the old one stops working at once. Owner only, single-A pods
 * only, not while taken down or being released, not for a banned owner. Returns the token once; only its hash is kept.
 */
export async function createDdnsToken(deps: Deps, user: SessionUser, name: string): Promise<{ ok: true; token: string } | ServiceError> {
  const pod = await ownedPod(deps, user, normName(name));
  if (!pod) return err(404, 'Pod not found.');
  if (pod.status === 'suspended') return err(403, TAKEN_DOWN);
  if (pod.status === 'deleting') return err(409, BEING_DELETED);
  if (!ddnsEligible(pod.records)) return err(409, DDNS_NEEDS_ONE_A);
  const token = newDdnsToken();
  const tokenHash = hashDdnsToken(token);
  const now = clock(deps);
  // Not counted toward the hourly change limit (it changes no record). The user row is locked and the ban re-read, and
  // the pod row is locked so a takedown or repoint can't slip in between the check and the insert.
  return deps.db.transaction(async (tx): Promise<{ ok: true; token: string } | ServiceError> => {
    const [u] = await tx.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, user.id)).for('update');
    if (!u || u.bannedAt) return err(403, "Your account can't change pods.");
    const [row] = await tx.select({ status: pods.status, records: pods.records }).from(pods).where(and(eq(pods.id, pod.id), eq(pods.userId, user.id))).for('update');
    if (!row || LOCKED.includes(row.status)) return err(409, 'This pod changed. Reload and try again.');
    if (!ddnsEligible(row.records)) return err(409, DDNS_NEEDS_ONE_A);
    await tx
      .insert(podDdnsTokens)
      .values({ podId: pod.id, tokenHash, createdAt: now })
      .onConflictDoUpdate({ target: podDdnsTokens.podId, set: { tokenHash, createdAt: now, lastUsedAt: null, lastIpChangeAt: null } });
    await audit(tx, now, user, 'ddns_on', pod.name);
    return { ok: true, token };
  });
}

/** Turns automatic updates off: the token is deleted. Owner only; nothing to do is still ok. */
export async function deleteDdnsToken(deps: Deps, user: SessionUser, name: string): Promise<{ ok: true } | ServiceError> {
  const pod = await ownedPod(deps, user, normName(name));
  if (!pod) return err(404, 'Pod not found.');
  const now = clock(deps);
  return deps.db.transaction(async (tx) => {
    const gone = await tx.delete(podDdnsTokens).where(eq(podDdnsTokens.podId, pod.id)).returning({ podId: podDdnsTokens.podId });
    if (gone.length) await audit(tx, now, user, 'ddns_off', pod.name);
    return { ok: true as const };
  });
}

/** DynDNS2 answer words. `badip` (Podu's own) refuses an address: IPv6, private or reserved, or flagged. */
export type DdnsCode = 'good' | 'nochg' | 'badauth' | 'notfqdn' | 'numhost' | 'abuse' | 'dnserr' | '911' | 'badip';
export type DdnsAnswer = { code: DdnsCode; ip?: string; detail?: string; retryAfter?: number };

export const IPV4_ONLY_DETAIL = 'IPv4 only. Send ip=<your IPv4 address> or call over IPv4.';

/**
 * The address to set: the one sent (`ip` or DynDNS2 `myip`, which may list an IPv4 and an IPv6 address separated by a
 * comma; the IPv6 one is ignored), else the caller's own. An IPv4-mapped IPv6 caller counts as its IPv4 address.
 */
export function pickAddress(sent: string | null, caller: string | null): { ip: string } | { refused: string } {
  if (sent !== null && sent.trim() !== '') {
    const parts = sent.split(',').map((p) => p.trim()).filter(Boolean);
    const v4 = parts.filter((p) => !looksIpv6(p));
    if (v4.length === 0) return { refused: IPV4_ONLY_DETAIL };
    if (v4.length > 1) return { refused: 'Send one IPv4 address.' };
    const v = validatePublicIp(v4[0]);
    return v.ok ? { ip: v4[0] } : { refused: v.error };
  }
  if (!caller) return { refused: 'Send ip=<your IPv4 address>.' };
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.process(caller);
  } catch {
    return { refused: 'Send ip=<your IPv4 address>.' };
  }
  if (addr.kind() !== 'ipv4') return { refused: IPV4_ONLY_DETAIL };
  const ip = addr.toString();
  const v = validatePublicIp(ip);
  return v.ok ? { ip } : { refused: v.error };
}

const BADAUTH: DdnsAnswer = { code: 'badauth' };

/**
 * One update call. `podName`: the pod the caller names (DynDNS2 user name and hostname), or undefined for the simple
 * form, where the token alone picks the pod. `sent`: the address given, or null. `caller`: the caller's address.
 */
export async function ddnsUpdate(deps: Deps, input: { token: string; podName?: string; sent: string | null; caller: string | null }): Promise<DdnsAnswer> {
  if (!DDNS_TOKEN_RE.test(input.token)) return BADAUTH;
  const hash = hashDdnsToken(input.token);
  const [row] = await deps.db
    .select({ tokenHash: podDdnsTokens.tokenHash, pod: pods, login: users.login, bannedAt: users.bannedAt })
    .from(podDdnsTokens)
    .innerJoin(pods, eq(pods.id, podDdnsTokens.podId))
    .innerJoin(users, eq(users.id, pods.userId))
    .where(eq(podDdnsTokens.tokenHash, hash));
  // The lookup is by hash; the constant-time compare keeps the check itself free of early exits.
  if (!row || !sameHash(row.tokenHash, hash)) return BADAUTH;
  const { pod } = row;
  if (input.podName !== undefined && normName(input.podName) !== pod.name) return BADAUTH;
  if (row.bannedAt || LOCKED.includes(pod.status) || !ddnsEligible(pod.records)) return BADAUTH;

  const now = clock(deps);
  const calls = await hit(deps.db, 'ddns-token', userScopeKey(pod.userId, `ddns:${pod.id}`), [{ seconds: 3600, max: DDNS_CALLS_PER_HOUR }], now);
  if (!calls.ok) return { code: 'abuse', detail: 'Too many updates this hour.', retryAfter: calls.retryAfter };

  const picked = pickAddress(input.sent, input.caller);
  if ('refused' in picked) return { code: 'badip', detail: picked.refused };
  const { ip } = picked;
  const stillMine = and(eq(podDdnsTokens.podId, pod.id), eq(podDdnsTokens.tokenHash, hash));

  if (pod.records['@'].A![0] === ip) {
    // nochg is free: no write to the pod, no audit row, no hourly limit.
    await deps.db.update(podDdnsTokens).set({ lastUsedAt: now }).where(stillMine);
    return { code: 'nochg', ip };
  }

  const owner: SessionUser = { id: pod.userId, login: row.login };
  const since = new Date(now.getTime() - DDNS_WRITE_MINUTES * MINUTE_MS);
  let tooSoon = 0;
  // The change time before this call, given back if DNS refuses the write so a retry isn't held by the 5-minute rule.
  let prevChange: Date | null = null;
  const r = await repointAddress(deps, owner, pod, ip, {
    actor: 'ddns',
    check: async (tx) => {
      // Locked so parallel calls with one token can't both pass the 5-minute rule.
      const [t] = await tx.select({ lastIpChangeAt: podDdnsTokens.lastIpChangeAt }).from(podDdnsTokens).where(stillMine).for('update');
      if (!t) return err(403, 'Token changed.');
      prevChange = t.lastIpChangeAt;
      if (t.lastIpChangeAt && t.lastIpChangeAt > since) {
        tooSoon = Math.max(1, Math.ceil((t.lastIpChangeAt.getTime() + DDNS_WRITE_MINUTES * MINUTE_MS - now.getTime()) / 1000));
        return err(429, `One address change every ${DDNS_WRITE_MINUTES} minutes.`);
      }
      return null;
    },
    saved: async (tx) => {
      await tx.update(podDdnsTokens).set({ lastUsedAt: now, lastIpChangeAt: now }).where(stillMine);
    },
  });
  if (r.ok) return { code: 'good', ip };
  switch (r.status) {
    case 429:
      return { code: 'abuse', detail: tooSoon ? `One address change every ${DDNS_WRITE_MINUTES} minutes.` : 'Too many changes in the last hour.', retryAfter: tooSoon || r.retryAfter };
    case 400:
      return { code: 'badip', detail: r.error };
    case 409:
      // A permanent DNS refusal; the same after a later write already replaced this one (nothing rolled back, the
      // change time stays the later write's; dnserr, so the client waits and tries again); the pod being released
      // meanwhile; or the pod changed under the call (try again later).
      if (r.error === EDIT_SUPERSEDED) return { code: 'dnserr' };
      if (r.error === DNS_REFUSED) {
        // The address was rolled back, so the slot this call took is given back (only if no later change took it).
        await deps.db.update(podDdnsTokens).set({ lastIpChangeAt: prevChange }).where(and(stillMine, eq(podDdnsTokens.lastIpChangeAt, now)));
        return { code: 'dnserr' };
      }
      return r.error === BEING_DELETED ? BADAUTH : { code: '911' };
    default:
      // 403 / 404: taken down, banned, token replaced, or the pod is gone meanwhile.
      return BADAUTH;
  }
}
