import { and, desc, eq, gte } from 'drizzle-orm';
import { abuseReports } from '@/db/schema';
import { deliverNow, queueReport } from '@/lib/desk/outbox';
import { NAME_RE } from '@/lib/pods/policy';
import type { Deps } from '@/lib/pods/service';
import { hit } from '@/lib/security/rate-limit';
import { cleanText } from '@/lib/text';

export const REASONS = ['phishing', 'malware', 'impersonation', 'spam', 'other'] as const;
export type ReportInput = { podName: string; reason: (typeof REASONS)[number]; details: string; reporterEmail?: string };
/** `retryAfter` (whole seconds) only on a 429, for the route's Retry-After header. */
export type ReportResult = { ok: true } | { ok: false; status: 400 | 429; error: string; retryAfter?: number };

const REPORTS_PER_POD_PER_HOUR = 5;
// Per client (IP key) and in total, counted in the rate_limits table.
const PER_IP_LIMIT = [{ seconds: 3600, max: 5 }];
const GLOBAL_LIMIT = [{ seconds: 3600, max: 200 }];
const HOUR_MS = 3_600_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ANY_CONTROL = /[\u0000-\u001f\u007f]/;
const bad = (error: string): ReportResult => ({ ok: false, status: 400, error });
const tooMany = (error: string, retryAfter: number): ReportResult => ({ ok: false, status: 429, error, retryAfter });

/**
 * Stores an anonymous abuse report. The pod need not exist. At most 5 reports per pod name per hour, counted
 * with a plain query (no lock), so a simultaneous burst can exceed 5 by a few; that is acceptable here.
 * Then at most 5 per hour per client (`clientKey` = ipKey(ip); never the raw IP) and 200 per hour in total. Only
 * reports that passed validation and the per-pod limit count; a per-client refusal does not use up the global count.
 * Every stored report is queued for Podu Desk (src/lib/desk/outbox.ts); the answer never depends on the desk.
 */
export async function createAbuseReport(deps: Deps, input: ReportInput, clientKey: string): Promise<ReportResult> {
  const podName = String(input.podName).trim().toLowerCase();
  if (!NAME_RE.test(podName)) return bad('Enter the pod name as it appears, like myapp.');
  if (!(REASONS as readonly string[]).includes(input.reason)) return bad('Choose a reason from the list.');
  // Postgres text can't hold NUL: C0 control characters other than tab, newline and CR are dropped from the details.
  const details = cleanText(input.details);
  if (details.length < 10 || details.length > 2000) return bad('Tell us what you saw in 10 to 2000 characters.');
  const email = typeof input.reporterEmail === 'string' ? input.reporterEmail.trim() : '';
  if (email && (email.length > 254 || !EMAIL_RE.test(email) || ANY_CONTROL.test(email))) return bad('That email address does not look right.');

  const now = (deps.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - HOUR_MS);
  // The newest few in the hour: at the limit, a slot frees when the oldest of them is an hour old.
  const recent = await deps.db
    .select({ at: abuseReports.createdAt })
    .from(abuseReports)
    .where(and(eq(abuseReports.podName, podName), gte(abuseReports.createdAt, since)))
    .orderBy(desc(abuseReports.createdAt))
    .limit(REPORTS_PER_POD_PER_HOUR);
  if (recent.length >= REPORTS_PER_POD_PER_HOUR) {
    const free = recent[REPORTS_PER_POD_PER_HOUR - 1].at.getTime() + HOUR_MS;
    return tooMany("Too many reports for this pod. We've got them.", Math.max(1, Math.ceil((free - now.getTime()) / 1000)));
  }
  const perIp = await hit(deps.db, 'report-ip', clientKey, PER_IP_LIMIT, now);
  if (!perIp.ok) return tooMany("You've sent several reports in the last hour. Try again later or email abuse@podu.dev.", perIp.retryAfter);
  const all = await hit(deps.db, 'report-all', 'global', GLOBAL_LIMIT, now);
  if (!all.ok) return tooMany("We're getting a lot of reports right now. Please email abuse@podu.dev.", all.retryAfter);

  // The report and its Podu Desk delivery row commit together (never one without the other), then one delivery try
  // that never fails or holds up the reporter for long: the sync cron retries what didn't go.
  const queued = await deps.db.transaction(async (tx) => {
    const [rep] = await tx.insert(abuseReports).values({ podName, reason: input.reason, details, reporterEmail: email || null, createdAt: now }).returning();
    return queueReport(tx, rep);
  });
  await deliverNow(deps, [queued]);
  return { ok: true };
}
