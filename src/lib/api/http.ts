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

/** A 429: { error } with a numeric Retry-After (whole seconds) and no-store. */
export const tooMany = (error: string, retryAfter: number) =>
  json({ error }, 429, { 'Cache-Control': 'no-store', 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) });

/** A service refusal as a response: a 429 that knows its wait gets Retry-After, anything else is a plain fail. */
export const failWith = (r: { status: number; error: string; retryAfter?: number }) =>
  r.status === 429 && r.retryAfter !== undefined ? tooMany(r.error, r.retryAfter) : fail(r.status, r.error);

function appOrigin(req: Request): string {
  if (process.env.AUTH_URL) {
    try {
      return new URL(process.env.AUTH_URL).origin;
    } catch {
      // fall through to the request origin
    }
  }
  return new URL(req.url).origin;
}

/** The host name reCAPTCHA must report: the AUTH_URL host, or the request host when AUTH_URL is unset. */
export const appHost = (req: Request): string => new URL(appOrigin(req)).hostname;

/** CSRF defence for cookie-authenticated writes: same-origin Origin header, plus JSON content type when a body is sent. */
export function csrfBlock(req: Request, opts: { json: boolean }): Response | null {
  const origin = req.headers.get('origin');
  const sameOrigin = origin !== null && origin === appOrigin(req);
  const jsonType = !opts.json || (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';
  return sameOrigin && jsonType ? null : fail(403, 'Request blocked.');
}

/**
 * The signed-in user, or null. Rejects sessions that lack a numeric id, a login or the sign-in account (provider and
 * its account id). Sessions from before the sign-in account was stored are upgraded or ended by the jwt callback
 * (src/lib/auth/config.ts), so they never reach here without one.
 */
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

/** Reads, size-caps and validates a JSON body. Returns a plain-message Response on any failure. */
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
  // A schema message meant for users is shown when it is the only kind of problem; anything else gets the generic line.
  const issues = parsed.error.issues;
  const shown = issues.length > 0 && issues.every((i) => USER_MESSAGES.has(i.message)) ? issues[0].message : GENERIC_400;
  return { response: fail(400, shown) };
}

const GENERIC_400 = 'Some fields are missing or invalid. Check the form and try again.';
/** Schema messages that are safe and useful to show as they are (they name no internals). */
const USER_MESSAGES: ReadonlySet<string> = new Set([PICK_PRESET, PICK_SELECTOR]);

const isIp = (s: string): boolean => ipaddr.IPv4.isValidFourPartDecimal(s) || ipaddr.IPv6.isValid(s);

/**
 * The client address for rate limits and reCAPTCHA. The trusted header is `x-real-ip`: Vercel sets it to the address of
 * the connecting client (it is what Vercel's own `ipAddress()` helper reads), and Vercel also overwrites
 * `x-forwarded-for` with that same single address, so a client can't choose either one. Without `x-real-ip` (local
 * development, tests) the first `x-forwarded-for` entry is used. `x-vercel-forwarded-for` and other proxy headers are
 * never read. A value that isn't a plain IP address counts as none, so made-up strings all share the 'unknown' key
 * instead of each getting fresh limits. Never logged or returned.
 */
export function clientIp(req: { headers: Headers }): string | null {
  const raw = (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? '').trim();
  return raw && isIp(raw) ? raw : null;
}

// Only short code-like strings (SQLSTATE 23505, ECONNREFUSED) are logged; anything else could carry data.
const CODE_RE = /^[A-Za-z0-9_]{1,32}$/;
const codeOf = (x: unknown): string | undefined => {
  const c = (x as { code?: unknown } | null | undefined)?.code;
  return typeof c === 'string' && CODE_RE.test(c) ? c : undefined;
};

/** What guarded() logs: the error class plus SQLSTATE / cause code / DnsError retryable flag. Never messages. */
export function errorFacts(e: unknown): { code?: string; causeCode?: string; retryable?: boolean } {
  const facts: { code?: string; causeCode?: string; retryable?: boolean } = {};
  const code = codeOf(e);
  if (code) facts.code = code;
  const causeCode = e instanceof Error ? codeOf(e.cause) : undefined;
  if (causeCode) facts.causeCode = causeCode;
  if (e instanceof DnsError) facts.retryable = e.retryable;
  return facts;
}

/** Last-resort wrapper: logs the error class and codes only (never messages or secrets) and never returns internals. */
export async function guarded(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    console.error('API error', e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return fail(500, 'Something went wrong. Please try again.');
  }
}

// A TXT record is a preset and a value: the server derives the name, so a `label` key is refused (strict). Only the
// `custom` preset takes a typed `name` (buildRecords refuses it on any other preset). DKIM keys name a selector from the
// fixed list. Loose bounds on the value and name only: buildRecords owns their rules (shape per preset, TXT_VALUE_MAX,
// the custom name rules, counts) and their messages.
const presetShape = z.enum(TXT_PRESET_IDS, { error: PICK_PRESET });
const selectorShape = z.enum(DKIM_SELECTORS, { error: PICK_SELECTOR });
const txtItem = z.strictObject({ preset: presetShape, value: z.string().max(2 * TXT_VALUE_MAX), selector: selectorShape.optional(), name: z.string().max(80).optional() });
const dkimCnameItem = z.strictObject({ selector: selectorShape, target: z.string().max(253) });
// Loose bounds only: buildRecords owns the MX rules (1–5 entries, priority 0–65535, host name) and their messages.
const mxItem = z.object({ priority: z.number(), host: z.string().max(253) });
/**
 * Claim and PATCH body. `host` only tells A (`server`) from CNAME (any other id, old card ids included): the stored
 * host comes from the target. `target`: one host name, or for `server` one or two IPv4 addresses separated by a comma
 * and/or spaces ("203.0.113.10, 203.0.113.11"). `txt` is the full list: PATCH replaces the pod's TXT records, so an
 * omitted `txt` means none (each entry a preset and a value, see txt-presets.ts); the same holds for `dkimCname`
 * (DKIM keys published as a CNAME). `mx` is never added by the user (MX comes through POST /api/mx-requests): a claim with
 * entries is refused; in a PATCH an omitted `mx` keeps the pod's approved MX records and `[]` removes them.
 */
export const targetShape = {
  host: z.enum(TARGET_HOST_IDS),
  target: z.string().max(253),
  txt: z.array(txtItem).max(20).optional(),
  dkimCname: z.array(dkimCnameItem).max(10).optional(),
  mx: z.array(mxItem).max(10).optional(),
};
/**
 * PATCH body: the target shape, where `host` and `target` come together or not at all. Without them only a reserved
 * pod may be edited (its `_x` TXT names; updatePod refuses the rest with "Choose where the pod points.").
 */
export const updateSchema = z
  .object({ ...targetShape, host: targetShape.host.optional(), target: targetShape.target.optional() })
  .refine((d) => (d.host === undefined) === (d.target === undefined));
const recaptchaTokenShape = z.string().min(1).max(4096);
// A claim or name request carries a v3 token, or a v2 checkbox token after the API asked for one (`challenge: 'v2'`).
const humanShape = {
  recaptchaToken: recaptchaTokenShape.optional(),
  recaptchaV2Token: recaptchaTokenShape.optional(),
  // The signed challenge the API issued with `challenge: 'v2'`; required (checked in the route) with a v2 token.
  challengeToken: z.string().max(512).optional(),
};
const hasHumanToken = (d: { recaptchaToken?: string; recaptchaV2Token?: string }) => d.recaptchaToken !== undefined || d.recaptchaV2Token !== undefined;
/** Claim: the name only, plus the human check. Strict: a target or any other field is refused. */
export const claimSchema = z.strictObject({ name: z.string().max(63), ...humanShape }).refine(hasHumanToken);
// Loose bounds only: the request services own the rules (2–6 nameservers, reason 10–500) and their messages.
export const nsRequestSchema = z.object({
  podName: z.string().max(100),
  nameservers: z.array(z.string().max(253)).max(10),
  reason: z.string().max(2000),
});
// Loose bounds only: createMxRequest owns the rules (1–5 mail servers, provider 2–60, reason 10–500) and their messages.
export const mxRequestSchema = z.object({
  podName: z.string().max(100),
  mailServers: z.array(mxItem).max(10),
  provider: z.string().max(200),
  reason: z.string().max(2000),
});
/** Turning on (or regenerating) automatic IP updates: the human check only. */
export const ddnsTokenSchema = z.strictObject({ ...humanShape }).refine(hasHumanToken);
/** A name request: the name and a reason only. Strict, like a claim. */
export const nameRequestSchema = z.strictObject({ name: z.string().max(63), reason: z.string().max(2000), ...humanShape }).refine(hasHumanToken);
// Loose bounds only: addSharedTxt owns the rules (known preset, value shape and domain, SHARED_TXT_VALUE_MAX) and their messages.
export const sharedTxtSchema = z.object({ preset: z.string().max(32), value: z.string().max(2000) });
// Loose shapes on purpose: createAbuseReport owns the field rules and their messages.
export const reportSchema = z.object({
  podName: z.string().max(100),
  reason: z.string().max(32),
  details: z.string().max(2000),
  reporterEmail: z.string().max(254).optional(),
  recaptchaToken: recaptchaTokenShape,
});
