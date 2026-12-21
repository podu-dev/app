import { sql } from 'drizzle-orm';
import { auditLog } from '@/db/schema';
import type { Db } from '@/db/client';
import { DnsError } from '@/lib/dns/types';
import type { PodRecords } from '@/lib/pods/records';
import { cleanText } from '@/lib/text';
import { announceLive, applyDns, settleFirst, type Deps, type ServiceError, type SessionUser } from '@/lib/pods/service';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** A refusal; `fields` holds one plain message per form field that is wrong, when the action is a form. */
export type AdminError = { ok: false; status: ServiceError['status']; error: string; fields?: Record<string, string> };
export type AdminResult<T = object> = ({ ok: true } & T) | AdminError;

/** Page size for the admin lists; the audit log uses its own. */
export const PAGE_SIZE = 50;
export const NOTE_MIN = 3;
export const NOTE_MAX = 500;

export const err = (status: AdminError['status'], error: string): AdminError => ({ ok: false, status, error });
export const clockOf = (d: Pick<Deps, 'now'>): Date => (d.now ?? (() => new Date()))();
export const actorOf = (u: SessionUser) => '@' + u.login;

/** A required decision note, cleaned (cleanText: no C0 controls but tab/newline/CR, trimmed), 3–500 characters. */
export function requiredNote(raw: unknown): { note: string } | AdminError {
  const note = cleanText(raw);
  return note.length < NOTE_MIN || note.length > NOTE_MAX ? err(400, `Write a note of ${NOTE_MIN} to ${NOTE_MAX} characters.`) : { note };
}

/** An optional note: blank reads as none; otherwise the same 3–500 rule. */
export function optionalNote(raw: unknown): { note: string | null } | AdminError {
  const t = cleanText(raw);
  return t ? requiredNote(t) : { note: null };
}

/** One audit row written by the admin, normally inside the caller's transaction. */
export function adminAudit(
  tx: Db | Tx,
  at: Date,
  admin: SessionUser,
  action: string,
  podName: string | null,
  before: unknown,
  after: unknown,
) {
  return tx.insert(auditLog).values({ userId: admin.id, actor: actorOf(admin), action, podName, before, after, createdAt: at });
}

/** Best-effort DNS removal: the DnsError is returned (the journal and the sync handle leftovers); anything else throws. */
export async function deleteDns(deps: Deps, podId: number): Promise<DnsError | null> {
  try {
    await deps.dns.deletePod(podId);
    return null;
  } catch (e) {
    if (e instanceof DnsError) return e;
    throw e;
  }
}

/** The provider refused the records for good (a non-retryable DnsError): the caller undoes its decision. */
export type Refused = { refused: DnsError };

/**
 * After a decision's commit: apply the records and settle the status (a retryable DnsError leaves the pod pending with
 * dns_error for the sync). A non-retryable DnsError is returned unsettled as `{refused}`, so the caller can undo the
 * decision. If the pod was taken down or set to deleting meanwhile, the records are removed again. With
 * `announceFirst`, the settle that makes a never-live pod active for the first time (a reserved pod's delegation)
 * mails "pod live", once, as an owner's first pointing does.
 */
export async function applyAndSettle(deps: Deps, id: number, name: string, records: PodRecords, opts: { announceFirst?: boolean } = {}): Promise<'active' | 'pending' | Refused> {
  const outcome = await applyDns(deps, id, name, records);
  if (outcome !== 'ok' && !outcome.retryable) return { refused: outcome };
  const { status, first } = await settleFirst(deps, id, outcome);
  if (first && opts.announceFirst) await announceLive(deps, id);
  if (status) return status;
  await deleteDns(deps, id);
  return 'pending';
}

/** ILIKE pattern for "contains `q`", with the LIKE wildcards in `q` escaped. */
export const containsPattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
export const prefixPattern = (q: string) => `${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

/** Correlated pod count for a query over `users`. Written out in full: drizzle leaves single-table columns unqualified. */
export const podCountOfUser = sql<number>`(select count(*) from "pods" where "pods"."user_id" = "users"."id")::int`;
