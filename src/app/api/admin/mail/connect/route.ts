import { clockOf } from '@/lib/admin/common';
import { requireAdminSession } from '@/lib/admin/guard';
import { adminOnlyMethod, NOT_FOUND_BODY } from '@/lib/admin/route';
import { csrfBlock, guarded, json } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import { authOrigin, BLOCKED_PATH, CONFIG_PATH, mailConfigFromEnv, mailPageUrl } from '@/lib/mail/config';
import { readConnection, rowStamp, type RowStamp } from '@/lib/mail/connection';
import { authorizeUrl, flowCookie, newPkce, newState, redirectUriFor } from '@/lib/mail/oauth';
import { loadMailKey } from '@/lib/mail/token-crypto';

export const dynamic = 'force-dynamic';

const see = (location: string, cookie?: string) =>
  new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });

/**
 * Admin › Email › Connect Outlook: a plain same-origin form post. Starts the Microsoft sign-in: state + PKCE verifier in
 * a sealed, short-lived cookie bound to this admin and to this admin session (its token hash: the callback can't see
 * the SameSite=Strict admin cookie), then 303 to the authorize URL. The redirect URI comes from AUTH_URL
 * only; without it (or without the Graph settings or MAIL_TOKEN_KEY) nothing starts: 303 back to result=config.
 */
export const POST = (req: Request) =>
  guarded(async () => {
    const signedIn = await requireAdminSession();
    if (!signedIn) return json(NOT_FOUND_BODY, 404);
    const { user: admin, sessionHash } = signedIn;
    // A plain form post: a failed same-origin check goes back to the page (fixed relative path) rather than a JSON 403.
    if (csrfBlock(req, { json: false })) return see(BLOCKED_PATH);
    const origin = authOrigin();
    // Without AUTH_URL: back to the page, by a fixed relative path (never anything taken from the request).
    if (!origin) return see(CONFIG_PATH);
    const config = mailConfigFromEnv();
    const key = loadMailKey(process.env.MAIL_TOKEN_KEY);
    if (!config || !key.ok) return see(mailPageUrl(origin, 'config'));
    const state = newState();
    const { verifier, challenge } = newPkce();
    const deps = getDeps();
    let stamp: RowStamp;
    try {
      // The row as it is now: the callback refuses the flow if a connect or disconnect happens before it returns.
      stamp = rowStamp(await readConnection(deps.db));
    } catch (e) {
      console.error('Mail sign-in not started', e instanceof Error ? e.name : 'unknown error');
      return see(mailPageUrl(origin, 'failed'));
    }
    const issuedAt = clockOf(deps).getTime();
    return see(authorizeUrl(config, { redirectUri: redirectUriFor(origin), state, challenge }), flowCookie(key.key, { state, verifier, adminId: admin.id, adminSession: sessionHash, issuedAt, ...stamp }));
  });

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
