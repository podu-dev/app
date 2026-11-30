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
const SETUP_ERRORS = new Set(['consent_required', 'invalid_scope', 'unauthorized_client', 'invalid_client', 'interaction_required']);
const SKEW_MS = 60_000;

type Finished = MailResult | { result: MailResult; keep: true };

async function finish(req: Request, admin: SessionUser, origin: string, key: MailKey, flow: Flow): Promise<Finished> {
  const config = mailConfigFromEnv();
  if (!config) return 'config';
  const deps = getDeps();
  const now = clockOf(deps);
  const age = now.getTime() - flow.issuedAt;
  if (age > FLOW_MAX_AGE_S * 1000 || age < -SKEW_MS) return 'expired';
  const q = new URL(req.url).searchParams;
  if (!sameSecret(q.get('state') ?? '', flow.state)) {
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
    await auditRefusedConnect(deps.db, admin, config.mailbox, now);
    return 'wrong_mailbox';
  }
  const saved = await saveConnection(
    deps.db,
    admin,
    config.mailbox,
    {
      refreshEnc: seal(key, 'mail:refresh', t.refreshToken),
      accessEnc: seal(key, 'mail:access', t.accessToken),
      accessExpiresAt: new Date(now.getTime() + t.expiresIn * 1000),
      grantedScopes: t.scope,
    },
    now,
    flow,
  );
  return saved ? 'connected' : 'expired';
}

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

export const GET = (req: Request) =>
  guarded(async () => {
    const found = await flowAdmin(req);
    if (!found) return json(NOT_FOUND_BODY, 404);
    const origin = authOrigin();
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
