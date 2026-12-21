/**
 * Client-side checks for the abuse report form. They mirror createAbuseReport (src/lib/reports/service.ts) so most
 * mistakes are caught before the reCAPTCHA call; the server stays the authority. The server's pod-name pattern lives
 * in src/lib/pods/policy.ts, which pulls in the profanity matcher and is too heavy for the browser, so it is repeated
 * here; tests/ui/report-form.test.tsx fails if the two ever drift apart.
 */

export const POD_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$/;
const PREFILL_RE = /^[A-Za-z0-9.-]{1,80}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const REPORT_REASONS = [
  { id: 'phishing', label: 'Phishing' },
  { id: 'malware', label: 'Malware' },
  { id: 'impersonation', label: 'Impersonation' },
  { id: 'spam', label: 'Spam or scam' },
  { id: 'other', label: 'Something else' },
] as const;
export type ReasonId = (typeof REPORT_REASONS)[number]['id'];

export const DETAILS_MAX = 2000;
const DETAILS_MIN = 10;
const EMAIL_MAX = 254;

export type ReportFields = { pod: string; reason: ReasonId | null; details: string; email: string };
export type ReportProblem = { field: 'pod' | 'reason' | 'details' | 'email'; message: string };

/**
 * What the pod field keeps while the user types: lower case, and only characters a pod name or a full
 * `name.podu.dev` address can hold. Dots stay, so typing a full address key by key isn't mangled.
 */
export const cleanPodInput = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9.-]/g, '');

/**
 * The pod name to check and send (on blur, submit and prefill): drop one full trailing `.podu.dev`. Any other dot
 * stays, so the name fails validation instead of being silently turned into a different pod.
 */
export const normalisePod = (raw: string) => cleanPodInput(raw).replace(/\.podu\.dev\.?$/, '');

/**
 * The pod a `?pod=` link prefills (lookup's "Report this pod", old /rules and /abuse links): normalised, and only when
 * it is a valid pod name; anything else leaves the field empty.
 */
export function prefillPod(raw: string | null | undefined): string {
  const v = (raw ?? '').trim();
  // Only characters a pod name or its full address can hold: anything else is not cleaned into some other name.
  if (!PREFILL_RE.test(v)) return '';
  const pod = normalisePod(v);
  return POD_NAME_RE.test(pod) ? pod : '';
}

/** The first problem with the form, in field order, or null when it can be sent. */
export function checkReport({ pod, reason, details, email }: ReportFields): ReportProblem | null {
  if (!pod) return { field: 'pod', message: 'Enter the pod you are reporting.' };
  if (!POD_NAME_RE.test(pod)) return { field: 'pod', message: 'Enter the pod name as it appears, like myapp.' };
  if (!reason) return { field: 'reason', message: 'Choose a reason from the list.' };
  const text = details.trim();
  if (text.length < DETAILS_MIN) return { field: 'details', message: 'Add a few words about what you saw.' };
  if (text.length > DETAILS_MAX) return { field: 'details', message: 'Tell us what you saw in 10 to 2000 characters.' };
  const mail = email.trim();
  if (mail && (mail.length > EMAIL_MAX || !EMAIL_RE.test(mail))) return { field: 'email', message: 'That email address does not look right.' };
  return null;
}
