import { clockOf } from '@/lib/admin/common';
import { isAdminBySessionHash } from '@/lib/admin/guard';
import { adminOnlyMethod, NOT_FOUND_BODY } from '@/lib/admin/route';
import { guarded, json, sessionUser } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import type { SessionUser } from '@/lib/pods/service';
import { authOrigin, CONFIG_PATH, mailConfigFromEnv, mailPageUrl, type MailResult } from '@/lib/mail/config';
import { auditRefusedConnect, isReplay, readConnection, saveConnection } from '@/lib/mail/connection';
import { clearFlowCookie, exchangeCode, fetchMe, FLOW_MAX_AGE_S, isMailbox, lateFetch, readFlow, redirectUriFor, safeCode, sameSecret, type Flow } from '@/lib/mail/oauth';
import { loadMailKey, seal, type MailKey } from '@/lib/mail/token-crypto';

export const dynamic = 'force-dynamic';

const CODE_MAX = 4096;
/** Microsoft `error=` values that point at the Entra app setup (consent, permissions, client), not at the admin. */
const SETUP_ERRORS = new Set(['consent_required', 'invalid_scope', 'unauthorized_client', 'invalid_client', 'interaction_required']);
// A flow "issued" more than a minute in the future is not ours to trust (clock skew allowance between instances).
const SKEW_MS = 60_000;

/**
 * The sign-in's outcome. Tokens are kept only for `connected`; anything else stores nothing. `keep`: the flow cookie
 * belongs to another, newer sign-in (a state mismatch with a valid cookie of this admin), so it is not cleared.
 */
type Finished = MailResult | { result: MailResult; keep: true };

async function finish(req: Request, admin: SessionUser, origin: string, key: MailKey, flow: Flow): Promise<Finished> {
  const config = mailConfigFromEnv();
  if (!config) return 'config';
  const deps = getDeps();
  const now = clockOf(deps);
  const age = now.getTime() - flow.issuedAt;
  if (age > FLOW_MAX_AGE_S * 1000 || age < -SKEW_MS) return 'expired';
  const q = new URL(req.url).searchParams;
  // Another tab may have started a newer sign-in: this stale callback fails, the newer cookie stays.
  if (!sameSecret(q.get('state') ?? '', flow.state)) {
    // Fixed text, plus Microsoft's sanitised error code when it sent one; never the state or the cookie.
    if (q.has('error')) console.error('Mail sign-in state mismatch', safeCode(q.get('error'), 'error'));
    else console.error('Mail sign-in state mismatch');
    return { result: 'failed', keep: true };
  }
  if (q.has('error')) {
    const error = q.get('error');
    console.error('Mail sign-in refused by Microsoft:', safeCode(error, 'error'));
    return SETUP_ERRORS.has(error ?? '') ? 'setup' : 'denied';
  }
  const code = q.get('code') ?? '';
  if (!code || code.length > CODE_MAX) return 'failed';
  if (isReplay(await readConnection(deps.db), flow)) return 'expired';
  const t = await exchangeCode(config, { code, verifier: flow.verifier, redirectUri: redirectUriFor(origin) }, lateFetch);
  if (!t.ok || !t.refreshToken) {
    console.error('Mail sign-in failed: code exchange', t.ok ? 'no_refresh_token' : t.code);
    return 'failed';
  }
  const me = await fetchMe(t.accessToken, lateFetch);
  if (!me.ok) {
    console.error('Mail sign-in failed: /me', me.code);
    return 'failed';
  }
  if (!isMailbox(me, config.mailbox)) {
    // The tokens of the other account are dropped here, never stored.
    await auditRefusedConnect(deps.db, admin, config.mailbox, now);
    return 'wrong_mailbox';
  }
  // Saved only if the row is still as it was at the start: a Disconnect (or another connect) during the exchange wins.
  const saved = await saveConnection(
    deps.db,
    admin,
    config.mailbox,
    {
      refreshEnc: seal(key, 'mail:refresh', t.refreshToken),
      accessEnc: seal(key, 'mail:access', t.accessToken),
      accessExpiresAt: new Date(now.getTime() + t.expiresIn * 1000),
      // What Microsoft granted (it may leave out a permission asked for): every later refresh asks for these only.
      grantedScopes: t.scope,
    },
    now,
    flow,
  );
  return saved ? 'connected' : 'expired';
}

/**
 * The admin this callback is for, or null (answered with the same 404 as any admin route). Microsoft's redirect back is
 * a cross-site navigation, so the browser holds back the SameSite=Strict admin cookie: it is not read here. Instead the
 * signed-in session (a Lax cookie) must be the admin that started the flow, and the admin session sealed into the flow
 * cookie at the start must still be a live admin session of that same account (validateAdminSessionHash: its admins
 * row, 12 hours at most, 2 hours idle; last_seen_at moves as on any admin request).
 */
async function flowAdmin(req: Request): Promise<{ admin: SessionUser; key: MailKey; flow: Flow } | null> {
  const user = await sessionUser();
  if (!user) return null;
  const key = loadMailKey(process.env.MAIL_TOKEN_KEY);
  if (!key.ok) return null;
  const flow = readFlow(key.key, req.headers.get('cookie'));
  if (!flow || flow.adminId !== user.id) return null;
  if (!(await isAdminBySessionHash(getDeps(), user, flow.adminSession))) return null;
  return { admin: user, key: key.key, flow };
}

/**
 * Microsoft's redirect back after Connect Outlook. Admins only (404 for anyone else): the admin is proven by the sealed
 * flow cookie and the signed-in session (flowAdmin), never by the admin cookie. Checks the flow (at most 10 minutes
 * old, the row unchanged since the start), the state, then exchanges the code with the PKCE verifier and accepts only
 * GRAPH_MAILBOX. Clears the cookie (except when it belongs to a newer sign-in whose
 * state this callback doesn't carry) and answers 303 to the fixed
 * `<AUTH_URL origin>/admin/mail?result=…` (the fixed relative `/admin/mail?result=config` when AUTH_URL is not usable),
 * never to anywhere taken from the request.
 */
export const GET = (req: Request) =>
  guarded(async () => {
    const found = await flowAdmin(req);
    if (!found) return json(NOT_FOUND_BODY, 404);
    const origin = authOrigin();
    // Without AUTH_URL: back to the page, by a fixed relative path (never anything taken from the request).
    if (!origin) return new Response(null, { status: 303, headers: { Location: CONFIG_PATH, 'Set-Cookie': clearFlowCookie(), 'Cache-Control': 'no-store' } });
    let done: Finished;
    try {
      done = await finish(req, found.admin, origin, found.key, found.flow);
    } catch (e) {
      console.error('Mail sign-in failed', e instanceof Error ? e.name : 'unknown error');
      done = 'failed';
    }
    const result = typeof done === 'string' ? done : done.result;
    const headers: Record<string, string> = { Location: mailPageUrl(origin, result), 'Cache-Control': 'no-store' };
    if (typeof done === 'string') headers['Set-Cookie'] = clearFlowCookie();
    return new Response(null, { status: 303, headers });
  });

export const POST = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;
