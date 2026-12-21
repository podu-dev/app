/**
 * Everything the pod page (/pods/<name>) shows, loaded on the server behind the ownership check: the pod as its owner
 * sees it, each record with its DNS sync state, this pod's email and nameserver requests, its Activity, and its public
 * record (what Look up shows). Null when the user doesn't own a pod of that name: the page answers 404
 * either way, so names can't be probed.
 */
import { eq } from 'drizzle-orm';
import { dnsRecords } from '@/db/schema';
import { githubLoginOf, linkedLogins, type LinkedLogin } from '@/lib/account/sign-ins';
import { recordKey } from '@/lib/dns/plan';
import { dnsProviderName } from '@/lib/dns/select';
import { listMyMxRequests, type MyMxRequest } from '@/lib/requests/mx';
import { listMyNsRequests, type MyNsRequest } from '@/lib/requests/ns';
import { listPodActivity, type ActivityItem } from './activity';
import { ddnsStatus, type DdnsStatus } from './ddns';
import { DNS_TTL_SECONDS } from './constants';
import { PUBLIC_RECORD_STATUSES, publicRecord } from './public-record';
import { getPublicPod, toMyPod, type MyPod, type PublicPod } from './queries';
import { recordRowsOf } from './record-rows';
import { normName, ownedPod, type Deps, type SessionUser } from './service';
import { sharedTxtByPod } from './shared-sync';
import { syncState, type SyncState } from './sync-state';

export type RecordView = { name: string; type: string; value: string; sync: SyncState };
export type PodDetail = {
  pod: MyPod;
  /** Every record value with its sync state. Empty for a taken-down pod (its records are out of DNS). */
  records: RecordView[];
  /** Fixed for every record Podu writes. */
  ttlSeconds: number;
  /** This pod's email (MX) and nameserver requests: open ones and those decided in the last 30 days, newest first. */
  mx: MyMxRequest[];
  ns: MyNsRequest[];
  activity: ActivityItem[];
  /** What Look up shows, or null while the pod is being released. */
  publicPod: PublicPod | null;
  /** The pod's public record as data (publicRecord), or null while it is taken down or being released. */
  publicRecord: Record<string, unknown> | null;
  /** The owner as the account they first signed in with (users.login comes from it); GitHub for users from before sign-in accounts were stored. */
  owner: LinkedLogin;
  /** The user's GitHub login, which GitHub Pages verification names its record after; '' without a linked GitHub account. */
  githubLogin: string;
  /** Automatic IP updates: whether a token exists, and when it was made and last used (never the token). */
  ddns: DdnsStatus;
};
export type DetailOptions = {
  /** Whether the DNS provider keeps the journal (Spaceship). Default: from DNS_PROVIDER. */
  journaled?: boolean;
};

function providerJournals(): boolean {
  try {
    return dnsProviderName() === 'spaceship';
  } catch {
    // A bad DNS_PROVIDER fails every DNS write loudly elsewhere; here the pod row's own state answers.
    return false;
  }
}

export async function getMyPodDetail(deps: Deps, user: SessionUser, rawName: string, opts: DetailOptions = {}): Promise<PodDetail | null> {
  const name = normName(rawName);
  const row = await ownedPod(deps, user, name);
  if (!row) return null;
  const now = (deps.now ?? (() => new Date()))();
  const journaled = opts.journaled ?? providerJournals();
  const [shared, journal, mx, ns, activity, publicPod, logins, ddns] = await Promise.all([
    sharedTxtByPod(deps.db, [row.id], now),
    journaled ? deps.db.select({ type: dnsRecords.type, name: dnsRecords.name, value: dnsRecords.value }).from(dnsRecords).where(eq(dnsRecords.podId, row.id)) : null,
    listMyMxRequests(deps, user),
    listMyNsRequests(deps, user),
    listPodActivity(deps, row),
    getPublicPod(deps, name),
    linkedLogins(deps.db, [user.id]),
    ddnsStatus(deps, row.id),
  ]);
  const linked = logins.get(user.id) ?? [];
  // The owner's oldest sign-in account (getPublicPod's owner); a user with none is from before they were stored (GitHub).
  const owner: LinkedLogin = publicPod
    ? { provider: publicPod.ownerProvider, login: publicPod.owner }
    : { provider: linked[0]?.provider ?? 'github', login: linked[0]?.login ?? user.login };
  const ghLogin = githubLoginOf(linked, user.login);
  const sharedEntries = shared.get(row.id) ?? [];
  const pod = toMyPod(row, ghLogin, sharedEntries, now);
  const ctx = { status: row.status, dnsError: row.dnsError, journal: journal ? new Set(journal.map(recordKey)) : null };
  const records = row.status === 'suspended' ? [] : recordRowsOf(row.name, row.records).map((r) => ({ ...r, sync: syncState(r, ctx) }));
  const verification = sharedEntries.map(({ name: n, value }) => ({ name: n, value }));
  const record = PUBLIC_RECORD_STATUSES.includes(row.status) ? publicRecord({ ...row, ...owner }, verification) : null;
  return {
    pod,
    records,
    ttlSeconds: DNS_TTL_SECONDS,
    mx: mx.filter((r) => r.podName === name),
    ns: ns.filter((r) => r.podName === name),
    activity,
    publicPod,
    publicRecord: record,
    owner,
    githubLogin: ghLogin,
    ddns,
  };
}
