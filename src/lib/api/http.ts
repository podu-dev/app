import ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { auth } from '@/auth';
import { DnsError } from '@/lib/dns/types';
import { isProviderAccountId, isProviderId } from '@/lib/auth/provider-ids';
import type { SignedInUser } from '@/lib/pods/service';
import { TARGET_HOST_IDS } from '@/lib/pods/records';
import { TXT_VALUE_MAX } from '@/lib/pods/validate';
import { DKIM_SELECTORS, PICK_PRESET, PICK_SELECTOR, TXT_PRESET_IDS } from '@/lib/pods/txt-presets';

export const MAX_BODY_BYTES = 16 * 1024;

export const json = (body: unknown, status = 200, headers?: Record<string, string>) => Response.json(body, { status, headers });
export const fail = (status: number, error: string) => json({ error }, status);

export const tooMany = (error: string, retryAfter: number) =>
  json({ error }, 429, { 'Cache-Control': 'no-store', 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) });

export const failWith = (r: { status: number; error: string; retryAfter?: number }) =>
  r.status === 429 && r.retryAfter !== undefined ? tooMany(r.error, r.retryAfter) : fail(r.status, r.error);

function appOrigin(req: Request): string {
  if (process.env.AUTH_URL) {
    try {
      return new URL(process.env.AUTH_URL).origin;
    } catch {
    }
  }
  return new URL(req.url).origin;
}

export const appHost = (req: Request): string => new URL(appOrigin(req)).hostname;

export function csrfBlock(req: Request, opts: { json: boolean }): Response | null {
  const origin = req.headers.get('origin');
  const sameOrigin = origin !== null && origin === appOrigin(req);
  const jsonType = !opts.json || (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';
  return sameOrigin && jsonType ? null : fail(403, 'Request blocked.');
}

export async function sessionUser(): Promise<SignedInUser | null> {
  const u = (await auth())?.user;
  if (!u) return null;
  const { id, login, provider, providerAccountId } = u;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !login) return null;
  if (!isProviderId(provider) || !isProviderAccountId(providerAccountId)) return null;
  return { id, login, provider, providerAccountId };
}

async function readCapped(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<{ data: z.infer<T> } | { response: Response }> {
  const text = await readCapped(req);
  if (text === null) return { response: fail(413, 'Request too large.') };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { response: fail(400, 'Send a valid JSON body.') };
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { data: parsed.data };
  const issues = parsed.error.issues;
  const shown = issues.length > 0 && issues.every((i) => USER_MESSAGES.has(i.message)) ? issues[0].message : GENERIC_400;
  return { response: fail(400, shown) };
}

const GENERIC_400 = 'Some fields are missing or invalid. Check the form and try again.';
const USER_MESSAGES: ReadonlySet<string> = new Set([PICK_PRESET, PICK_SELECTOR]);

const isIp = (s: string): boolean => ipaddr.IPv4.isValidFourPartDecimal(s) || ipaddr.IPv6.isValid(s);

export function clientIp(req: { headers: Headers }): string | null {
  const raw = (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? '').trim();
  return raw && isIp(raw) ? raw : null;
}

const CODE_RE = /^[A-Za-z0-9_]{1,32}$/;
const codeOf = (x: unknown): string | undefined => {
  const c = (x as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && CODE_RE.test(c) ? c : undefined;
};

export function errorFacts(e: unknown): { code?: string; causeCode?: string; retryable?: boolean } {
  const facts: { code?: string; causeCode?: string; retryable?: boolean } = {};
  const code = codeOf(e);
  if (code) facts.code = code;
  const causeCode = e instanceof Error ? codeOf(e.cause) : undefined;
  if (causeCode) facts.causeCode = causeCode;
  if (e instanceof DnsError) facts.retryable = e.retryable;
  return facts;
}

export async function guarded(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    console.error('API error', e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return fail(500, 'Something went wrong. Please try again.');
  }
}

const presetShape = z.enum(TXT_PRESET_IDS, { error: PICK_PRESET });
const selectorShape = z.enum(DKIM_SELECTORS, { error: PICK_SELECTOR });
const txtItem = z.strictObject({ preset: presetShape, value: z.string().max(2 * TXT_VALUE_MAX), selector: selectorShape.optional(), name: z.string().max(80).optional() });
const dkimCnameItem = z.strictObject({ selector: selectorShape, target: z.string().max(253) });
const mxItem = z.object({ priority: z.number(), host: z.string().max(253) });
export const targetShape = {
  host: z.enum(TARGET_HOST_IDS),
  target: z.string().max(253),
  txt: z.array(txtItem).max(20).optional(),
  dkimCname: z.array(dkimCnameItem).max(10).optional(),
  mx: z.array(mxItem).max(10).optional(),
};
export const updateSchema = z
  .object({ ...targetShape, host: targetShape.host.optional(), target: targetShape.target.optional() })
  .refine((d) => (d.host === undefined) === (d.target === undefined));
const recaptchaTokenShape = z.string().min(1).max(4096);
const humanShape = {
  recaptchaToken: recaptchaTokenShape.optional(),
  recaptchaV2Token: recaptchaTokenShape.optional(),
  challengeToken: z.string().max(512).optional(),
};
const hasHumanToken = (d: { recaptchaToken?: string; recaptchaV2Token?: string }) => d.recaptchaToken !== undefined || d.recaptchaV2Token !== undefined;
export const claimSchema = z.strictObject({ name: z.string().max(63), ...humanShape }).refine(hasHumanToken);
export const nsRequestSchema = z.object({
  podName: z.string().max(100),
  nameservers: z.array(z.string().max(253)).max(10),
  reason: z.string().max(2000),
});
export const mxRequestSchema = z.object({
  podName: z.string().max(100),
  mailServers: z.array(mxItem).max(10),
  provider: z.string().max(200),
  reason: z.string().max(2000),
});
export const ddnsTokenSchema = z.strictObject({ ...humanShape }).refine(hasHumanToken);
export const nameRequestSchema = z.strictObject({ name: z.string().max(63), reason: z.string().max(2000), ...humanShape }).refine(hasHumanToken);
export const sharedTxtSchema = z.object({ preset: z.string().max(32), value: z.string().max(2000) });
export const reportSchema = z.object({
  podName: z.string().max(100),
  reason: z.string().max(32),
  details: z.string().max(2000),
  reporterEmail: z.string().max(254).optional(),
  recaptchaToken: recaptchaTokenShape,
});
