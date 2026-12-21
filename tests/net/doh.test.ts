import { describe, expect, it, vi } from 'vitest';
import { resolves, resolvesDelegated } from '@/lib/net/doh';

type Ans = { Status: number; Answer?: { type: number; data: string }[] };
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/dns-json' } }));
/** A fake fetch answering per record type (A or AAAA). */
const byType = (a: Ans | Error, aaaa: Ans | Error = { Status: 0 }) =>
  vi.fn((url: string) => {
    const type = new URL(url).searchParams.get('type');
    const r = type === 'A' ? a : aaaa;
    return r instanceof Error ? Promise.reject(r) : reply(r);
  });

describe('resolves (DNS over HTTPS)', () => {
  it('true when the A query has an A answer; asks Cloudflare with the JSON accept header and a timeout', async () => {
    const f = byType({ Status: 0, Answer: [{ type: 1, data: '203.0.113.5' }] });
    expect(await resolves('ns1.example.com', f as unknown as typeof fetch)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://cloudflare-dns.com/dns-query');
    expect(u.searchParams.get('name')).toBe('ns1.example.com');
    expect(u.searchParams.get('type')).toBe('A');
    expect(new Headers(init.headers).get('accept')).toBe('application/dns-json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('follows a CNAME chain: true when an A record is among the answers', async () => {
    const f = byType({ Status: 0, Answer: [{ type: 5, data: 'other.example.net.' }, { type: 1, data: '203.0.113.5' }] });
    expect(await resolves('ns1.example.com', f as unknown as typeof fetch)).toBe(true);
  });

  it('tries AAAA when A has no answer, true on an AAAA answer', async () => {
    const f = byType({ Status: 0 }, { Status: 0, Answer: [{ type: 28, data: '2001:db8::1' }] });
    expect(await resolves('ns1.example.com', f as unknown as typeof fetch)).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
    expect(new URL(f.mock.calls[1][0] as string).searchParams.get('type')).toBe('AAAA');
  });

  it('false when neither A nor AAAA answers', async () => {
    expect(await resolves('ns1.example.com', byType({ Status: 0 }, { Status: 0, Answer: [] }) as unknown as typeof fetch)).toBe(false);
  });

  it('false on NXDOMAIN', async () => {
    expect(await resolves('nope.example.com', byType({ Status: 3 }, { Status: 3 }) as unknown as typeof fetch)).toBe(false);
  });

  it('false when a non-zero Status carries answers anyway', async () => {
    const odd = { Status: 2, Answer: [{ type: 1, data: '203.0.113.5' }] };
    expect(await resolves('ns1.example.com', byType(odd, odd) as unknown as typeof fetch)).toBe(false);
  });

  it('false on a network error, an HTTP error or an unreadable body; never throws', async () => {
    expect(await resolves('ns1.example.com', byType(new Error('offline'), new Error('offline')) as unknown as typeof fetch)).toBe(false);
    const http500 = vi.fn(() => reply({ Status: 0, Answer: [{ type: 1, data: '203.0.113.5' }] }, 500));
    expect(await resolves('ns1.example.com', http500 as unknown as typeof fetch)).toBe(false);
    const junk = vi.fn(() => Promise.resolve(new Response('not json', { status: 200 })));
    expect(await resolves('ns1.example.com', junk as unknown as typeof fetch)).toBe(false);
    const wrongShape = vi.fn(() => reply({ Status: 0, Answer: 'x' }));
    expect(await resolves('ns1.example.com', wrongShape as unknown as typeof fetch)).toBe(false);
  });

  it('false without asking for an empty or over-long name', async () => {
    const f = byType({ Status: 0, Answer: [{ type: 1, data: '203.0.113.5' }] });
    expect(await resolves('', f as unknown as typeof fetch)).toBe(false);
    expect(await resolves('a'.repeat(254), f as unknown as typeof fetch)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('resolvesDelegated (NS pods: DNS over HTTPS NS, then SOA)', () => {
  /** A fake fetch answering per record type. */
  const perType = (answers: Record<string, Ans | Error>) =>
    vi.fn((url: string) => {
      const r = answers[new URL(url).searchParams.get('type') ?? ''] ?? { Status: 0 };
      return r instanceof Error ? Promise.reject(r) : reply(r);
    });

  it('true on an NS answer; asks for type NS first', async () => {
    const f = perType({ NS: { Status: 0, Answer: [{ type: 2, data: 'ns1.example.net.' }] } });
    expect(await resolvesDelegated('alice.podu.dev', f as unknown as typeof fetch)).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    expect(new URL(f.mock.calls[0][0] as string).searchParams.get('type')).toBe('NS');
  });

  it('true on an SOA answer when NS has none', async () => {
    const f = perType({ NS: { Status: 0 }, SOA: { Status: 0, Answer: [{ type: 6, data: 'ns1.example.net. admin.example.net. 1 2 3 4 5' }] } });
    expect(await resolvesDelegated('alice.podu.dev', f as unknown as typeof fetch)).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
    expect(new URL(f.mock.calls[1][0] as string).searchParams.get('type')).toBe('SOA');
  });

  it('false on SERVFAIL (a lame delegation), NXDOMAIN, an answer of another type, or a network error', async () => {
    expect(await resolvesDelegated('alice.podu.dev', perType({ NS: { Status: 2 }, SOA: { Status: 2 } }) as unknown as typeof fetch)).toBe(false);
    expect(await resolvesDelegated('alice.podu.dev', perType({ NS: { Status: 3 }, SOA: { Status: 3 } }) as unknown as typeof fetch)).toBe(false);
    const cnameOnly = { Status: 0, Answer: [{ type: 5, data: 'x.example.net.' }] };
    expect(await resolvesDelegated('alice.podu.dev', perType({ NS: cnameOnly, SOA: cnameOnly }) as unknown as typeof fetch)).toBe(false);
    expect(await resolvesDelegated('alice.podu.dev', perType({ NS: new Error('x'), SOA: new Error('x') }) as unknown as typeof fetch)).toBe(false);
  });

  it('false without asking for an empty or over-long name', async () => {
    const f = perType({ NS: { Status: 0, Answer: [{ type: 2, data: 'ns1.example.net.' }] } });
    expect(await resolvesDelegated('', f as unknown as typeof fetch)).toBe(false);
    expect(await resolvesDelegated('a'.repeat(254), f as unknown as typeof fetch)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});
