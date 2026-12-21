/**
 * Whether one of a pod's records is in DNS yet, for the pod page's records table. Server only (it reads journal keys). Records
 * match the journal by the DNS planner's canonical key (recordKey), the same identity the sync uses.
 *
 * The DNS journal (dns_records) is Podu's proof of what it wrote, kept by the Spaceship provider. Until the cutover the
 * zone is on Azure DNS, whose provider keeps no journal: then the pod row's own state answers (pending or a retryable
 * error = waiting, settled = live). A permanent refusal (dns_error "permanent: …") marks every record the journal
 * doesn't hold as refused. The raw provider text never leaves the server: only a plain reason from a fixed list.
 */
import { recordKey } from '@/lib/dns/plan';
import { PERMANENT_DNS_ERROR } from './constants';

export type SyncState = { kind: 'live' } | { kind: 'waiting' } | { kind: 'refused'; reason: string };
export type SyncContext = {
  /** The pod row's status (pods.status). */
  status: string;
  /** The pod row's dns_error, raw. */
  dnsError: string | null;
  /** recordKey (src/lib/dns/plan.ts) of every journal row of the pod, or null when the DNS provider keeps no journal. */
  journal: ReadonlySet<string> | null;
};
type RecordKey = { type: string; name: string; value: string };

const REASONS: Record<string, string> = {
  'Name is held by another pod': 'another pod already uses this name',
  'Name is held by a record Podu does not manage': "a record Podu doesn't manage already uses this name",
  'Protected name': 'this name is kept for Podu itself',
  'Too many records in one change': 'too many records in one change',
  'Invalid record set': "the record isn't valid",
  'Record outside pod scope': "the record isn't valid",
  'Duplicate record set in request': "the record isn't valid",
};
const OTHER = 'the DNS provider turned it down';

const isPermanent = (e: string | null): e is string => e?.startsWith(PERMANENT_DNS_ERROR) ?? false;

/** A permanent dns_error in plain words. Unknown provider texts (which can carry URLs or codes) get one safe sentence. */
export function refusedReason(dnsError: string): string {
  const raw = dnsError.startsWith(PERMANENT_DNS_ERROR) ? dnsError.slice(PERMANENT_DNS_ERROR.length) : dnsError;
  return REASONS[raw.trim()] ?? OTHER;
}

export function syncState(record: RecordKey, ctx: SyncContext): SyncState {
  if (ctx.journal) {
    if (ctx.journal.has(recordKey(record))) return { kind: 'live' };
    return isPermanent(ctx.dnsError) ? { kind: 'refused', reason: refusedReason(ctx.dnsError) } : { kind: 'waiting' };
  }
  if (isPermanent(ctx.dnsError)) return { kind: 'refused', reason: refusedReason(ctx.dnsError) };
  return ctx.status === 'pending' || ctx.dnsError ? { kind: 'waiting' } : { kind: 'live' };
}

export function syncLabel(s: SyncState): string {
  if (s.kind === 'live') return 'Live in DNS';
  if (s.kind === 'waiting') return 'Waiting to sync';
  return `Refused: ${s.reason}`;
}
