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

export const POST = (req: Request) =>
  guarded(async () => {
    const signedIn = await requireAdminSession();
    if (!signedIn) return json(NOT_FOUND_BODY, 404);
    const { user: admin, sessionHash } = signedIn;
    if (csrfBlock(req, { json: false })) return see(BLOCKED_PATH);
    const origin = authOrigin();
    if (!origin) return see(CONFIG_PATH);
    const config = mailConfigFromEnv();
    const key = loadMailKey(process.env.MAIL_TOKEN_KEY);
    if (!config || !key.ok) return see(mailPageUrl(origin, 'config'));
    const state = newState();
    const { verifier, challenge } = newPkce();
    const deps = getDeps();
    let stamp: RowStamp;
    try {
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
