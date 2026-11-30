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

export const cleanPodInput = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9.-]/g, '');

export const normalisePod = (raw: string) => cleanPodInput(raw).replace(/\.podu\.dev\.?$/, '');

export function prefillPod(raw: string | null | undefined): string {
  const v = (raw ?? '').trim();
  if (!PREFILL_RE.test(v)) return '';
  const pod = normalisePod(v);
  return POD_NAME_RE.test(pod) ? pod : '';
}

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
