import { appHost, clientIp } from '@/lib/api/http';
import { verifyChallenge, type ChallengeAction } from './challenge';
import { verifyRecaptcha, verifyRecaptchaV2 } from './recaptcha';

export type HumanTokens = { v3: string | undefined; v2: string | undefined; challenge: string | undefined };

/**
 * A v2 checkbox token is verified on its own (v3 is skipped), but only alongside a valid, unexpired
 * challenge token issued to this user for `action`; without one Google is not asked at all. Otherwise v3 runs for
 * `action`, and a v3 reply that failed only on its score asks the browser for the v2 checkbox.
 */
export async function checkHuman(req: Request, userId: number, action: ChallengeAction, t: HumanTokens): Promise<'ok' | 'challenge' | 'fail'> {
  if (t.v2 !== undefined) {
    if (t.challenge === undefined || !verifyChallenge(t.challenge, userId, action)) return 'fail';
    return (await verifyRecaptchaV2(t.v2, clientIp(req), appHost(req))).ok ? 'ok' : 'fail';
  }
  if (t.v3 === undefined) return 'fail';
  const v3 = await verifyRecaptcha(t.v3, clientIp(req), appHost(req), action);
  return v3.ok ? 'ok' : v3.lowScore ? 'challenge' : 'fail';
}
