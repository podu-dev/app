/** Mail settings from the environment. Read on each call, never logged. */

export type MailConfig = {
  tenantId: string;
  clientId: string;
  /** The code exchange and refresh are a confidential client. */
  clientSecret: string;
  /** The one mailbox that signs in and sends (hello@podu.dev). */
  mailbox: string;
  /** The only From address, an alias of the mailbox (noreply@podu.dev). */
  from: string;
};

type Env = Record<string, string | undefined>;

/** The variables mail needs, for the "not configured" notice. MAIL_TOKEN_KEY is checked on its own (token-crypto). */
export const MAIL_ENV_VARS = ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_MAILBOX', 'MAIL_FROM'] as const;

/** Null when any variable is missing or blank. */
export function mailConfigFromEnv(env: Env = process.env): MailConfig | null {
  const v = MAIL_ENV_VARS.map((k) => env[k]?.trim() ?? '');
  if (v.some((x) => !x)) return null;
  const [tenantId, clientId, clientSecret, mailbox, from] = v;
  return { tenantId, clientId, clientSecret, mailbox, from };
}

const LOCALHOST = new Set(['localhost', '127.0.0.1']);

/**
 * The dashboard origin from AUTH_URL: https, or http on localhost outside production. Null otherwise. The mail sign-in
 * redirect URI and the callback's redirect are built from this only, never from the request host.
 */
export function authOrigin(env: Env = process.env): string | null {
  const raw = env.AUTH_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && env.NODE_ENV !== 'production' && LOCALHOST.has(url.hostname)) return url.origin;
  return null;
}

/** What the sign-in callback reports back to Admin › Email (`?result=`). */
export const MAIL_RESULTS = ['connected', 'wrong_mailbox', 'denied', 'setup', 'expired', 'failed', 'config', 'blocked'] as const;
export type MailResult = (typeof MAIL_RESULTS)[number];

/** The fixed page the sign-in returns to, on the AUTH_URL origin. */
export const mailPageUrl = (origin: string, result: MailResult): string => `${origin}/admin/mail?result=${result}`;

/** Where the sign-in routes send the admin when AUTH_URL is not usable: a fixed relative path. */
export const CONFIG_PATH = '/admin/mail?result=config';
/** Where Connect Outlook sends a post that failed the same-origin check: a fixed relative path. */
export const BLOCKED_PATH = '/admin/mail?result=blocked';
