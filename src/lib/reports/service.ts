import { and, desc, eq, gte } from 'drizzle-orm';
import { abuseReports } from '@/db/schema';
import { deliverNow, queueReport } from '@/lib/desk/outbox';
import { NAME_RE } from '@/lib/pods/policy';
import type { Deps } from '@/lib/pods/service';
import { hit } from '@/lib/security/rate-limit';
import { cleanText } from '@/lib/text';

export const REASONS = ['phishing', 'malware', 'impersonation', 'spam', 'other'] as const;
export type ReportInput = { podName: string; reason: (typeof REASONS)[number]; details: string; reporterEmail?: string };
export type ReportResult = { ok: true } | { ok: false; status: 400 | 429; error: string; retryAfter?: number };

const REPORTS_PER_POD_PER_HOUR = 5;
const PER_IP_LIMIT = [{ seconds: 3600, max: 5 }];
const GLOBAL_LIMIT = [{ seconds: 3600, max: 200 }];
const HOUR_MS = 3_600_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ANY_CONTROL = /[\u0000-\u001f\u007f]/;
const bad = (error: string): ReportResult => ({ ok: false, status: 400, error });
const tooMany = (error: string, retryAfter: number): ReportResult => ({ ok: false, status: 429, error, retryAfter });

export async function createAbuseReport(deps: Deps, input: ReportInput, clientKey: string): Promise<ReportResult> {
  const podName = String(input.podName).trim().toLowerCase();
  if (!NAME_RE.test(podName)) return bad('Enter the pod name as it appears, like myapp.');
  if (!(REASONS as readonly string[]).includes(input.reason)) return bad('Choose a reason from the list.');
  const details = cleanText(input.details);
  if (details.length < 10 || details.length > 2000) return bad('Tell us what you saw in 10 to 2000 characters.');
  const email = typeof input.reporterEmail === 'string' ? input.reporterEmail.trim() : '';
  if (email && (email.length > 254 || !EMAIL_RE.test(email) || ANY_CONTROL.test(email))) return bad('That email address does not look right.');

  const now = (deps.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - HOUR_MS);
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

  const queued = await deps.db.transaction(async (tx) => {
    const [rep] = await tx.insert(abuseReports).values({ podName, reason: input.reason, details, reporterEmail: email || null, createdAt: now }).returning();
    return queueReport(tx, rep);
  });
  await deliverNow(deps, [queued]);
  return { ok: true };
}
