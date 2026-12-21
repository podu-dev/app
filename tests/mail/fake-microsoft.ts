import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import type { Db } from '@/db/client';
import { mailConnection } from '@/db/schema';
import type { MailConfig } from '@/lib/mail/config';
import { loadMailKey, seal, type MailKey } from '@/lib/mail/token-crypto';

/** A fake Microsoft identity platform + Graph for the mail tests. Never talks to the network. */

export const CONFIG: MailConfig = { tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'SUPER-SECRET', mailbox: 'hello@podu.dev', from: 'noreply@podu.dev' };
export const TOKEN_URL = 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token';
export const SEND_URL = 'https://graph.microsoft.com/v1.0/me/sendMail';
export const ME_URL = 'https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail';

export const newKey = (): { raw: string; key: MailKey } => {
  const raw = randomBytes(32).toString('base64');
  const k = loadMailKey(raw);
  if (!k.ok) throw new Error('bad test key');
  return { raw, key: k.key };
};

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export type Call = { method: string; url: string; body?: string; headers: Record<string, string>; signal?: AbortSignal | null };

type Opts = {
  /** Return a Response to override the default for a call. */
  respond?: (c: Call) => Response | undefined | Promise<Response | undefined>;
  /** Who /me says signed in. */
  me?: { userPrincipalName?: string | null; mail?: string | null };
  /** Token requests wait until this many have arrived (a concurrent refresh race). */
  tokenBarrier?: number;
  expiresIn?: number;
};

export function fakeMicrosoft(opts: Opts = {}) {
  const calls: Call[] = [];
  let n = 0;
  let waiting: (() => void)[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? String(init.body) : undefined, headers: (init?.headers ?? {}) as Record<string, string>, signal: init?.signal };
    calls.push(c);
    const custom = await opts.respond?.(c);
    if (custom) return custom;
    if (c.url === TOKEN_URL) {
      const i = ++n;
      if (opts.tokenBarrier) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          if (waiting.length >= opts.tokenBarrier!) {
            for (const w of waiting) w();
            waiting = [];
          }
        });
      }
      return json({ token_type: 'Bearer', access_token: `at-${i}`, refresh_token: `rt-${i}`, expires_in: opts.expiresIn ?? 3599 });
    }
    if (c.url === ME_URL) return json({ userPrincipalName: 'hello@podu.dev', mail: 'hello@podu.dev', ...opts.me });
    if (c.url === SEND_URL) return new Response(null, { status: 202 });
    return new Response('unexpected', { status: 599 });
  });
  return {
    impl: impl as unknown as typeof fetch,
    calls,
    tokenCalls: () => calls.filter((c) => c.url === TOKEN_URL),
    sends: () => calls.filter((c) => c.url === SEND_URL),
  };
}

/** A connected row with sealed tokens. */
export async function seedConnected(
  db: Db,
  key: MailKey,
  o: { access?: string; refresh?: string; accessExpiresAt: Date; version?: number; at?: Date },
): Promise<void> {
  const at = o.at ?? new Date('2027-01-01T00:00:00Z');
  await db.insert(mailConnection).values({
    id: 1,
    mailbox: 'hello@podu.dev',
    status: 'connected',
    refreshTokenEnc: seal(key, 'mail:refresh', o.refresh ?? 'rt-0'),
    accessTokenEnc: seal(key, 'mail:access', o.access ?? 'at-0'),
    accessExpiresAt: o.accessExpiresAt,
    connectedAt: at,
    connectedBy: 1,
    version: o.version ?? 1,
    updatedAt: at,
  });
}

/** Strings that must never reach a log line. */
export const SECRETS = ['SUPER-SECRET', 'at-0', 'at-1', 'at-2', 'rt-0', 'rt-1', 'rt-2', 'alice@example.com', 'alice', 'Your pod is live', 'Hello Alice', 'the-code', 'hello@podu.dev', 'noreply@podu.dev'];

/** Everything a console spy saw, one string per call. */
export const logged = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((args) => args.map(String).join(' '));
