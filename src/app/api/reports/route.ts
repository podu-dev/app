import { getDeps } from '@/lib/deps';
import { createAbuseReport } from '@/lib/reports/service';
import { verifyRecaptcha } from '@/lib/security/recaptcha';
import { ipKey } from '@/lib/security/rate-limit';
import { appHost, clientIp, csrfBlock, fail, failWith, guarded, json, parseBody, reportSchema } from '@/lib/api/http';
import { LIMIT_WAIT_MESSAGE, limitByIp, type Limit } from '@/lib/api/limit';

// Room for one Podu Desk delivery try after the commit (5 s timeout, capped; never fails the request).
export const maxDuration = 30;

// Every attempt, counted before the body is read and reCAPTCHA is asked. The service's own limits (5 accepted reports
// per pod and per address per hour, 200 in total) still apply to the reports that pass.
const ATTEMPT_LIMIT: Limit = {
  bucket: 'report-req',
  windows: [
    { seconds: 60, max: 10 },
    { seconds: 3600, max: 30 },
  ],
  error: LIMIT_WAIT_MESSAGE,
};

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const deps = getDeps();
    const limited = await limitByIp(deps, req, ATTEMPT_LIMIT);
    if (limited) return limited;
    const parsed = await parseBody(req, reportSchema);
    if ('response' in parsed) return parsed.response;
    const { recaptchaToken, ...input } = parsed.data;
    const ip = clientIp(req);
    const human = await verifyRecaptcha(recaptchaToken, ip, appHost(req), 'report');
    if (!human.ok) return fail(400, "Please try again — we couldn't confirm you're human.");
    const r = await createAbuseReport(deps, input as Parameters<typeof createAbuseReport>[1], ipKey(ip));
    return r.ok ? json({ ok: true }, 201) : failWith(r);
  });
}
