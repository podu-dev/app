import { vi } from 'vitest';

/** One Spaceship zone item as the API lists it. */
export type Item = { type: string; name: string; [k: string]: unknown };
export type Call = { method: string; url: string; body?: unknown };

const custom = { group: { type: 'custom' } };
export const A = (name: string, address: string): Item => ({ type: 'A', name, address, ttl: 300, ...custom });
export const CNAME = (name: string, cname: string): Item => ({ type: 'CNAME', name, cname, ttl: 300, ...custom });
export const TXT = (name: string, value: string): Item => ({ type: 'TXT', name, value, ttl: 300, ...custom });

const FIELDS = ['address', 'cname', 'preference', 'exchange', 'nameserver', 'value'];
const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/\.$/, '');
const same = (x: Item, y: Item) =>
  x.type === y.type && x.name.toLowerCase() === y.name.toLowerCase() && FIELDS.every((f) => (x.type === 'TXT' ? x[f] === y[f] : norm(x[f]) === norm(y[f])));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** In-memory Spaceship DNS API behind an injected fetch (never the network). */
export function spaceshipServer(initial: Item[] = []) {
  const zone: Item[] = [...initial];
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    if (c.method === 'GET') {
      const u = new URL(c.url);
      const skip = Number(u.searchParams.get('skip'));
      const take = Math.min(Number(u.searchParams.get('take')), 100);
      return json({ items: zone.slice(skip, skip + take), total: zone.length });
    }
    if (c.method === 'PUT') {
      for (const it of (c.body as { items: Item[] }).items) if (!zone.some((z) => same(z, it))) zone.push({ ...it, ...custom });
      return new Response(null, { status: 204 });
    }
    if (c.method === 'DELETE') {
      for (const it of c.body as Item[]) {
        const i = zone.findIndex((z) => same(z, it));
        if (i >= 0) zone.splice(i, 1);
      }
      return new Response(null, { status: 204 });
    }
    return json({}, 405);
  });
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { impl: impl as unknown as typeof fetch, calls, writes, zone };
}
