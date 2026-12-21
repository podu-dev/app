import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isTokenHash } from '@/lib/admin/token-hash';
import type { MailConfig } from './config';
import { sanitizeScopes, SIGN_IN_SCOPE } from './scopes';
import { openSealed, seal, type MailKey } from './token-crypto';

/**
 * Delegated Microsoft sign-in for the mail mailbox (Admin › Email): auth code + PKCE (S256) + state. Pure helpers with
 * an injectable fetch; nothing here logs, and no function throws on a network or Microsoft error (they come back as a
 * short code-like string).
 */

/** What Connect Outlook asks for: mail and OneDrive files. A refresh asks only for the row's granted scopes (scopes.ts). */
export const SCOPE = SIGN_IN_SCOPE;
export const CALLBACK_PATH = '/api/admin/mail/callback';
export const TIMEOUT_MS = 8000;
const GRAPH_ME = 'https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail';
/** Token endpoint errors that only a new sign-in can fix. */
const RECONNECT_ERRORS = new Set(['invalid_grant', 'interaction_required', 'consent_required']);
const CODE_RE = /^[A-Za-z0-9_]{1,64}$/;

/** A Microsoft or Graph error code when it is short and code-like, else `http_<status>`. Safe to store and log. */
export const safeCode = (code: unknown, status: number | string): string => (typeof code === 'string' && CODE_RE.test(code) ? code : `http_${status}`);

const b64url = (b: Buffer) => b.toString('base64url');
const authority = (c: MailConfig) => `https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0`;

/** fetch looked up at call time, so a test can stub the global. */
export const lateFetch: typeof fetch = (input, init) => fetch(input, init);

export const redirectUriFor = (origin: string) => origin + CALLBACK_PATH;

/** 32 random bytes as the PKCE verifier, and its S256 challenge. */
export function newPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export const newState = (): string => b64url(randomBytes(32));

/** Constant-time string compare (different lengths are simply unequal). */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The authorize URL: account picker, the mailbox as the login hint. */
export function authorizeUrl(c: MailConfig, o: { redirectUri: string; state: string; challenge: string }): string {
  const q = new URLSearchParams({
    client_id: c.clientId,
    response_type: 'code',
    redirect_uri: o.redirectUri,
    response_mode: 'query',
    scope: SCOPE,
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    login_hint: c.mailbox,
  });
  return `${authority(c)}/authorize?${q.toString()}`;
}

export type TokenResult =
  /** `scope`: what Microsoft says the token carries, sanitised (null when it sent none). */
  | { ok: true; accessToken: string; refreshToken: string | null; expiresIn: number; scope: string | null }
  /** `reconnect`: the grant is gone (invalid_grant, interaction or consent required); only a new sign-in helps. */
  | { ok: false; reconnect: boolean; code: string };

/** A safe code for a fetch that threw: its error class (TimeoutError, TypeError…), else `http_network`. */
export const networkCode = (e: unknown) => safeCode(e instanceof Error ? e.name : undefined, 'network');

async function tokenRequest(c: MailConfig, scope: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenResult> {
  let res: Response;
  try {
    res = await fetchImpl(`${authority(c)}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, scope, ...params }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return { ok: false, reconnect: false, code: networkCode(e) };
  }
  let data: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown; error?: unknown } | null = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const error = data?.error;
    return { ok: false, reconnect: typeof error === 'string' && RECONNECT_ERRORS.has(error), code: safeCode(error, res.status) };
  }
  const expiresIn = Number(data?.expires_in);
  if (!data || typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    return { ok: false, reconnect: false, code: 'bad_token_response' };
  }
  const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null;
  return { ok: true, accessToken: data.access_token, refreshToken, expiresIn, scope: sanitizeScopes(data.scope) };
}

/** Exchanges the callback's code, with the PKCE verifier and the same redirect URI. */
export const exchangeCode = (c: MailConfig, o: { code: string; verifier: string; redirectUri: string }, fetchImpl: typeof fetch) =>
  tokenRequest(c, SCOPE, { grant_type: 'authorization_code', code: o.code, code_verifier: o.verifier, redirect_uri: o.redirectUri }, fetchImpl);

/**
 * A new access token (and, as Microsoft rotates them, usually a new refresh token). `scope`: only what the connection
 * was granted (scopeForRefresh), never a permission it lacks.
 */
export const refreshTokens = (c: MailConfig, refreshToken: string, scope: string, fetchImpl: typeof fetch) =>
  tokenRequest(c, scope, { grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl);

export type Me = { ok: true; userPrincipalName: string | null; mail: string | null } | { ok: false; code: string };

/** Who signed in: GET /me (userPrincipalName, mail). */
export async function fetchMe(accessToken: string, fetchImpl: typeof fetch): Promise<Me> {
  let res: Response;
  try {
    res = await fetchImpl(GRAPH_ME, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    return { ok: false, code: networkCode(e) };
  }
  if (!res.ok) return { ok: false, code: `http_${res.status}` };
  try {
    const d = (await res.json()) as { userPrincipalName?: unknown; mail?: unknown };
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return { ok: true, userPrincipalName: str(d.userPrincipalName), mail: str(d.mail) };
  } catch {
    return { ok: false, code: 'bad_me_response' };
  }
}

/** The signed-in account is the mailbox: its userPrincipalName or mail equals it, ignoring case. */
export function isMailbox(me: { userPrincipalName: string | null; mail: string | null }, mailbox: string): boolean {
  const want = mailbox.trim().toLowerCase();
  return [me.userPrincipalName, me.mail].some((v) => v !== null && v.trim().toLowerCase() === want);
}

// ---- The flow cookie: state + verifier, bound to the admin, sealed with the token key. ----

// __Host- (against cookie tossing): a pod on a sibling host can't set or shadow it (no Domain, Path=/, Secure).
// The value is sealed anyway, and readFlow tries every cookie of the name.
export const FLOW_COOKIE = '__Host-podu_mail_oauth';
export const FLOW_MAX_AGE_S = 600;
// Secure always: local testing over http://localhost needs a browser that keeps Secure cookies there (Chrome, Firefox).
const COOKIE_ATTRS = 'HttpOnly; Secure; SameSite=Lax; Path=/';

/**
 * `connectedAtMs` / `updatedAtMs`: the mail_connection row as it was when the sign-in started (0 without a row). The
 * callback refuses the flow as a replay when either changed (a connect or disconnect happened since).
 * `adminSession`: the token hash of the admin session that started it. Microsoft's redirect back is a cross-site
 * navigation, so the browser holds back the SameSite=Strict admin cookie there; the callback proves the admin with this
 * instead (still a live session of the signed-in account).
 */
export type Flow = { state: string; verifier: string; adminId: number; adminSession: string; issuedAt: number; connectedAtMs: number; updatedAtMs: number };

/** The Set-Cookie value that starts a sign-in. */
export const flowCookie = (k: MailKey, f: Flow): string => `${FLOW_COOKIE}=${seal(k, 'mail:oauth-cookie', JSON.stringify(f))}; ${COOKIE_ATTRS}; Max-Age=${FLOW_MAX_AGE_S}`;

/** The Set-Cookie value that clears it. */
export const clearFlowCookie = (): string => `${FLOW_COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`;

const isFlow = (v: unknown): v is Flow => {
  const f = v as Partial<Flow> | null;
  return (
    typeof f === 'object' && f !== null &&
    typeof f.state === 'string' && f.state.length > 0 &&
    typeof f.verifier === 'string' && f.verifier.length > 0 &&
    typeof f.adminId === 'number' && Number.isSafeInteger(f.adminId) &&
    isTokenHash(f.adminSession) &&
    typeof f.issuedAt === 'number' && Number.isFinite(f.issuedAt) &&
    typeof f.connectedAtMs === 'number' && Number.isSafeInteger(f.connectedAtMs) &&
    typeof f.updatedAtMs === 'number' && Number.isSafeInteger(f.updatedAtMs)
  );
};

/**
 * The flow from the Cookie header, or null. Every cookie with the name is tried (a sibling host could add its own),
 * and only one that opens with the key and has the right shape counts. Expiry and the admin are checked by the caller.
 */
export function readFlow(k: MailKey, cookieHeader: string | null): Flow | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== FLOW_COOKIE) continue;
    const opened = openSealed(k, 'mail:oauth-cookie', part.slice(i + 1).trim());
    if (!opened.ok) continue;
    try {
      const f: unknown = JSON.parse(opened.value);
      if (isFlow(f)) return f;
    } catch {
      // not ours
    }
  }
  return null;
}
