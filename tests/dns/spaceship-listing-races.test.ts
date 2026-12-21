import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { MemoryJournal, type JournalRow } from '@/lib/dns/journal';

const cfg: SpaceshipConfig = { apiKey: 'K', apiSecret: 'S', domain: 'podu.dev', baseUrl: 'https://spaceship.test/api/v1', dryRun: false };
type Item = { type: string; name: string; [k: string]: unknown };
const custom = { group: { type: 'custom' } };
const A = (name: string, address: string): Item => ({ type: 'A', name, address, ttl: 3600, ...custom });
const CN = (name: string, cname: string): Item => ({ type: 'CNAME', name, cname, ttl: 3600, ...custom });
const j = (podId: number, type: JournalRow['type'], name: string, value: string): JournalRow => ({ podId, type, name, value });
/** Rows without `writtenAt`, for comparing contents. */
const bare = (rows: JournalRow[]): JournalRow[] => rows.map(({ podId, type, name, value }) => ({ podId, type, name, value }));
const same = (x: Item, y: Item) => x.type === y.type && x.name.toLowerCase() === y.name.toLowerCase() && ['address', 'cname', 'value'].every((f) => x[f] === y[f]);

function server(zone: Item[], onGet?: (skip: number, zone: Item[]) => void, afterGet?: (zone: Item[]) => void) {
  const calls: { method: string; body?: unknown }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, body });
    if (method === 'GET') {
      const skip = Number(new URL(String(input)).searchParams.get('skip'));
      onGet?.(skip, zone);
      const res = new Response(JSON.stringify({ items: zone.slice(skip, skip + 100), total: zone.length }), { status: 200 });
      afterGet?.(zone);
      return res;
    }
    if (method === 'PUT') for (const it of body.items) if (!zone.some((z) => same(z, it))) zone.push({ ...it, ...custom });
    if (method === 'DELETE') for (const it of body as Item[]) { const i = zone.findIndex((z) => same(z, it)); if (i >= 0) zone.splice(i, 1); }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { impl, calls, zone };
}
const filler = (n: number) => Array.from({ length: n }, (_, i) => A(`a${String(i).padStart(3, '0')}`, '203.0.113.1'));

describe('Spaceship listing under concurrent zone changes', () => {
  beforeEach(() => { for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it('deletePod never clears the row of a record that is still live', async () => {
    const zone = [...filler(100), CN('zed', 'old.vercel.app'), ...Array.from({ length: 30 }, (_, i) => A(`zz${i}`, '203.0.113.2'))];
    let fired = false;
    const s = server(zone, (skip, z) => { if (skip === 100 && !fired) { fired = true; z.splice(0, 1); } });
    const journal = new MemoryJournal();
    await journal.record([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
    const err = await new SpaceshipDnsProvider(cfg, journal, s.impl).deletePod(7).then(() => null, (e) => e);
    const stillLive = s.zone.some((z) => z.name === 'zed');
    if (stillLive) expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
    expect(err?.retryable).toBe(true); // refused as "zone changed"
  });

  it('(a) delete-early + add-late keeps total equal: a hidden journaled record is NOT deleted and its row is kept', async () => {
    const zone = [...filler(100), CN('zed', 'old.vercel.app'), ...Array.from({ length: 30 }, (_, i) => A(`zz${i}`, '203.0.113.2'))];
    let fired = false;
    const s = server(zone, (skip, z) => { if (skip === 100 && !fired) { fired = true; z.splice(0, 1); z.push(A('zzzz', '203.0.113.3')); } });
    const journal = new MemoryJournal();
    await journal.record([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
    await new SpaceshipDnsProvider(cfg, journal, s.impl).deletePod(7);
    expect(s.zone.some((z) => z.name === 'zed')).toBe(true); // hidden, so not deleted
    expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'zed', 'old.vercel.app')]); // journal safety holds
  });

  it('(a) apply with a hidden foreign A at the needed name: the foreign record is never deleted (only a missed refusal)', async () => {
    const zone = [...filler(100), A('zed', '198.51.100.7'), ...Array.from({ length: 30 }, (_, i) => A(`zz${i}`, '203.0.113.2'))];
    let fired = false;
    const s = server(zone, (skip, z) => { if (skip === 100 && !fired) { fired = true; z.splice(0, 1); z.push(A('zzzz', '203.0.113.3')); } });
    await new SpaceshipDnsProvider(cfg, new MemoryJournal(), s.impl).applyPod(7, 'zed', [{ relativeName: 'zed', type: 'A', values: ['203.0.113.10'] }]);
    expect(s.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    expect(s.zone).toContainEqual(A('zed', '198.51.100.7'));
  });

  it('(c) an empty page before total is a retryable refusal with zero writes', async () => {
    const zone = [...filler(100), CN('zed', 'old.vercel.app')];
    const s = server(zone, (skip, z) => { if (skip === 100) z.length = 100; });
    const journal = new MemoryJournal();
    await journal.record([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
    const e = await new SpaceshipDnsProvider(cfg, journal, s.impl).deletePod(7).then(() => null, (x) => x);
    expect(e).toMatchObject({ retryable: true });
    expect(s.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });
});
