import { describe, expect, it, vi } from 'vitest';
import { liveCheck } from '@/lib/pods/live-check';
import { probe } from '@/lib/net/reach';

const NOW = new Date('2026-11-23T10:00:00.000Z');
const dohAnswer = (type: number) => new Response(JSON.stringify({ Status: 0, Answer: [{ type }] }), { status: 200 });
const noAnswer = () => new Response(JSON.stringify({ Status: 3 }), { status: 200 });

/** A fake network: DoH answers from `dns` (by query type), HEAD from `http` (by scheme). Records each URL asked. */
function net(o: { dns?: Record<string, number | null>; http?: Record<string, 'ok' | 'fail'> }) {
  const asked: string[] = [];
  const f = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.startsWith('https://cloudflare-dns.com/')) {
      const type = new URL(url).searchParams.get('type')!;
      const t = o.dns?.[type];
      return t ? dohAnswer(t) : noAnswer();
    }
    const scheme = url.split(':')[0];
    if (o.http?.[scheme] === 'ok') return new Response(null, { status: 404 });
    throw new TypeError('fetch failed');
  });
  return { f: f as unknown as typeof fetch, asked };
}

/** A network that never answers until the request is aborted. */
const hanging = (() =>
  vi.fn(
    (_: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('timed out', 'TimeoutError')))),
  )) as () => typeof fetch;

describe('liveCheck (Check now): a DoH resolve and an HTTPS request, nothing stored', () => {
  it('resolves and answers over HTTPS (any status counts, redirects not followed)', async () => {
    const { f, asked } = net({ dns: { A: 1 }, http: { https: 'ok' } });
    const r = await liveCheck({ name: 'alice', records: { '@': { CNAME: 'alice.vercel.app' } } }, { fetch: f, now: () => NOW });
    expect(r).toEqual({ resolves: true, reaches: true, https: true, httpsProblem: null, at: NOW.toISOString() });
    expect(asked).toContain('HEAD https://alice.podu.dev/');
    expect(asked.some((a) => a.includes('cloudflare-dns.com') && a.includes('name=alice.podu.dev'))).toBe(true);
    expect(asked).not.toContain('HEAD http://alice.podu.dev/');
  });

  it('answers only over plain HTTP: reaches, but no HTTPS', async () => {
    const { f } = net({ dns: { AAAA: 28 }, http: { http: 'ok' } });
    expect(await liveCheck({ name: 'bob', records: { '@': { A: ['203.0.113.10'] } } }, { fetch: f, now: () => NOW })).toEqual({
      resolves: true,
      reaches: true,
      https: false,
      httpsProblem: 'other',
      at: NOW.toISOString(),
    });
  });

  it('nothing answers: all false', async () => {
    const { f } = net({});
    expect(await liveCheck({ name: 'c', records: { '@': { CNAME: 'x.netlify.app' } } }, { fetch: f, now: () => NOW })).toEqual({
      resolves: false,
      reaches: false,
      https: false,
      httpsProblem: 'other',
      at: NOW.toISOString(),
    });
  });

  it('a hanging network times out quickly and reads as false (never throws)', async () => {
    const started = Date.now();
    const r = await liveCheck({ name: 'slow', records: { '@': { CNAME: 'x.netlify.app' } } }, { fetch: hanging(), now: () => NOW, timeoutMs: 40 });
    expect(r).toEqual({ resolves: false, reaches: false, https: false, httpsProblem: 'timeout', at: NOW.toISOString() });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('own nameservers: asks for NS, makes no web request (like the scan)', async () => {
    const { f, asked } = net({ dns: { NS: 2 } });
    const r = await liveCheck({ name: 'deleg', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }, { fetch: f, now: () => NOW });
    expect(r).toEqual({ resolves: true, reaches: null, https: null, httpsProblem: null, at: NOW.toISOString() });
    expect(asked.every((a) => a.includes('cloudflare-dns.com'))).toBe(true);
  });
});

describe('probe (shared with the scan cron)', () => {
  it('tries https first, then http; each attempt bounded by the timeout', async () => {
    expect(await probe('x.podu.dev', net({ http: { https: 'ok' } }).f)).toEqual({ reaches: true, https: true, httpsProblem: null });
    expect(await probe('x.podu.dev', net({ http: { http: 'ok' } }).f)).toEqual({ reaches: true, https: false, httpsProblem: 'other' });
    expect(await probe('x.podu.dev', hanging(), 30)).toEqual({ reaches: false, https: false, httpsProblem: 'timeout' });
  });

  /** fetch as Node's undici fails: TypeError('fetch failed') with the socket or TLS error as `cause` (sometimes nested). */
  const failing = (cause: unknown, http: 'ok' | 'fail' = 'ok') =>
    vi.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith('https://')) throw new TypeError('fetch failed', { cause });
      if (http === 'ok') return new Response(null, { status: 200 });
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
  const coded = (code: string, message = `${code}: https://secret.example/path?token=abc`) => Object.assign(new Error(message), { code });

  it.each([
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'name-mismatch'],
    ['CERT_HAS_EXPIRED', 'expired'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'untrusted'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'untrusted'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'untrusted'],
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'untrusted'],
    ['ECONNREFUSED', 'refused'],
    ['ECONNRESET', 'refused'],
    ['EAI_AGAIN', 'other'],
    ['ERR_SOMETHING_NEW', 'other'],
  ])('maps https cause code %s to %s (http still answers)', async (code, problem) => {
    expect(await probe('x.podu.dev', failing(coded(code)))).toEqual({ reaches: true, https: false, httpsProblem: problem });
  });

  it('timeouts: AbortError or TimeoutError, on the error or its cause', async () => {
    expect((await probe('x.podu.dev', failing(new DOMException('aborted', 'AbortError')))).httpsProblem).toBe('timeout');
    expect((await probe('x.podu.dev', failing(new DOMException('timed out', 'TimeoutError')))).httpsProblem).toBe('timeout');
  });

  it('finds the code a few causes down, not without limit; nothing at all is other', async () => {
    const nested = new Error('outer', { cause: new Error('middle', { cause: coded('CERT_HAS_EXPIRED') }) });
    expect((await probe('x.podu.dev', failing(nested))).httpsProblem).toBe('expired');
    let deep: unknown = coded('CERT_HAS_EXPIRED');
    for (let i = 0; i < 10; i++) deep = new Error(`level ${i}`, { cause: deep });
    expect((await probe('x.podu.dev', failing(deep))).httpsProblem).toBe('other');
    expect((await probe('x.podu.dev', failing(undefined))).httpsProblem).toBe('other');
    expect((await probe('x.podu.dev', failing('a string, not an error'))).httpsProblem).toBe('other');
  });

  it('keeps the https reason when http fails too, and never carries the error message', async () => {
    const r = await probe('x.podu.dev', failing(coded('ERR_TLS_CERT_ALTNAME_INVALID'), 'fail'));
    expect(r).toEqual({ reaches: false, https: false, httpsProblem: 'name-mismatch' });
    expect(JSON.stringify(r)).not.toContain('secret.example');
  });

  it('liveCheck passes the reason through; the scan reads only `reaches`', async () => {
    const f = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith('https://cloudflare-dns.com/')) return dohAnswer(1);
      if (url.startsWith('https://')) throw new TypeError('fetch failed', { cause: coded('ERR_TLS_CERT_ALTNAME_INVALID') });
      return new Response(null, { status: 308 });
    }) as unknown as typeof fetch;
    const r = await liveCheck({ name: 'alice', records: { '@': { CNAME: 'alice.netlify.app' } } }, { fetch: f, now: () => NOW });
    expect(r).toEqual({ resolves: true, reaches: true, https: false, httpsProblem: 'name-mismatch', at: NOW.toISOString() });
  });
});
