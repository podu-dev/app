export type MailConfig = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  mailbox: string;
  from: string;
};

type Env = Record<string, string | undefined>;

export const MAIL_ENV_VARS = ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_MAILBOX', 'MAIL_FROM'] as const;

export function mailConfigFromEnv(env: Env = process.env): MailConfig | null {
  const v = MAIL_ENV_VARS.map((k) => env[k]?.trim() ?? '');
  if (v.some((x) => !x)) return null;
  const [tenantId, clientId, clientSecret, mailbox, from] = v;
  return { tenantId, clientId, clientSecret, mailbox, from };
}

const LOCALHOST = new Set(['localhost', '127.0.0.1']);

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

export const MAIL_RESULTS = ['connected', 'wrong_mailbox', 'denied', 'setup', 'expired', 'failed', 'config', 'blocked'] as const;
export type MailResult = (typeof MAIL_RESULTS)[number];

export const mailPageUrl = (origin: string, result: MailResult): string => `${origin}/admin/mail?result=${result}`;

export const CONFIG_PATH = '/admin/mail?result=config';
export const BLOCKED_PATH = '/admin/mail?result=blocked';
