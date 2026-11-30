import { describe, expect, it, vi } from 'vitest';
import { liveCheck } from '@/lib/pods/live-check';
import { probe } from '@/lib/net/reach';

const NOW = new Date('2026-11-23T10:00:00.000Z');
const dohAnswer = (type: number) => new Response(JSON.stringify({ Status: 0, Answer: [{ type }] }), { status: 200 });
const noAnswer = () => new Response(JSON.stringify({ Status: 3 }), { status: 200 });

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

const hanging = (() =>
  vi.fn(
    (_: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('timed out', 'TimeoutError')))),
  )) as () => typeof fetch;

describe('liveCheck (Check now): a DoH resolve and an HTTPS request, nothing stored', () => {
  it('resolves and answers over HTTPS (any status counts, redirects not followed)', async () => {
    const { f, asked } = net({ dns: { A: 1 }, http: { https: 'ok' } });
    const r = await liveCheck({ name: 'alice', records: { '@': { CNAME: 'alice.vercel.app' } } }, { fetch: f, now: () => NOW });
    expect(r).toEqual({ resolves: true, reaches: true, https: true, at: NOW.toISOString() });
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
      at: NOW.toISOString(),
    });
  });

  it('nothing answers: all false', async () => {
    const { f } = net({});
    expect(await liveCheck({ name: 'c', records: { '@': { CNAME: 'x.netlify.app' } } }, { fetch: f, now: () => NOW })).toEqual({
      resolves: false,
      reaches: false,
      https: false,
      at: NOW.toISOString(),
    });
  });

  it('a hanging network times out quickly and reads as false (never throws)', async () => {
    const started = Date.now();
    const r = await liveCheck({ name: 'slow', records: { '@': { CNAME: 'x.netlify.app' } } }, { fetch: hanging(), now: () => NOW, timeoutMs: 40 });
    expect(r).toEqual({ resolves: false, reaches: false, https: false, at: NOW.toISOString() });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('own nameservers: asks for NS, makes no web request (like the scan)', async () => {
    const { f, asked } = net({ dns: { NS: 2 } });
    const r = await liveCheck({ name: 'deleg', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }, { fetch: f, now: () => NOW });
    expect(r).toEqual({ resolves: true, reaches: null, https: null, at: NOW.toISOString() });
    expect(asked.every((a) => a.includes('cloudflare-dns.com'))).toBe(true);
  });
});

describe('probe (shared with the scan cron)', () => {
  it('tries https first, then http; each attempt bounded by the timeout', async () => {
    expect(await probe('x.podu.dev', net({ http: { https: 'ok' } }).f)).toEqual({ reaches: true, https: true });
    expect(await probe('x.podu.dev', net({ http: { http: 'ok' } }).f)).toEqual({ reaches: true, https: false });
    expect(await probe('x.podu.dev', hanging(), 30)).toEqual({ reaches: false, https: false });
  });
});
