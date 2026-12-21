import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestDb } from '../helpers/db';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { DbJournal, MemoryJournal, type DnsJournal, type JournalRow } from '@/lib/dns/journal';
import { planSync, type SyncPlan } from '@/lib/dns/plan';

// Race: a sync journal drop must never remove the row of a record that an applyPod
// re-asserted after the sync's confirming listing started.

const cfg: SpaceshipConfig = { apiKey: 'K', apiSecret: 'S', domain: 'podu.dev', baseUrl: 'https://spaceship.test/api/v1', dryRun: false };
type Item = { type: string; name: string; [k: string]: unknown };
const custom = { group: { type: 'custom' } };
const A = (name: string, address: string): Item => ({ type: 'A', name, address, ttl: 3600, ...custom });
const CN = (name: string, cname: string): Item => ({ type: 'CNAME', name, cname, ttl: 3600, ...custom });
const j = (podId: number, type: JournalRow['type'], name: string, value: string): JournalRow => ({ podId, type, name, value });
const bare = (rows: JournalRow[]) => rows.map(({ podId, type, name, value }) => ({ podId, type, name, value }));
const same = (x: Item, y: Item) => x.type === y.type && x.name.toLowerCase() === y.name.toLowerCase() && ['address', 'cname', 'value'].every((f) => x[f] === y[f]);

/** A fake clock the journal and the provider share; `tick` moves it forward. */
function fakeClock(start = Date.parse('2027-01-01T00:00:00Z')) {
  let t = start;
  return { now: () => new Date(t), tick: (ms: number) => { t += ms; } };
}

/** A fake Spaceship zone. `afterGet` runs after a GET was answered and before the provider continues. */
function server(zone: Item[], afterGet?: (zone: Item[]) => Promise<void>) {
  const calls: { method: string; body?: unknown }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, body });
    if (method === 'GET') {
      const skip = Number(new URL(String(input)).searchParams.get('skip'));
      const res = new Response(JSON.stringify({ items: zone.slice(skip, skip + 500), total: zone.length }), { status: 200 });
      await afterGet?.(zone);
      return res;
    }
    if (method === 'PUT') for (const it of body.items) if (!zone.some((z) => same(z, it))) zone.push({ ...it, ...custom });
    if (method === 'DELETE') for (const it of body as Item[]) { const i = zone.findIndex((z) => same(z, it)); if (i >= 0) zone.splice(i, 1); }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { impl, calls, zone };
}

type Clock = ReturnType<typeof fakeClock>;
const stores: [string, (clock: Clock) => Promise<DnsJournal>][] = [
  ['MemoryJournal', async (c) => new MemoryJournal({ clock: c.now })],
  ['DbJournal', async (c) => new DbJournal(await createTestDb(), { clock: c.now })],
];

describe.each(stores)('applySyncPlan against a racing applyPod (%s)', (_label, make) => {
  beforeEach(() => { for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  const desired = (values: string[]) => new Map([[7, { name: 'alice', sets: [{ relativeName: 'alice', type: 'CNAME' as const, values }], status: 'active' }]]);

  it('(b) a drop racing applyPod (re-assert + PUT between the sync GET and the drop) never orphans a live record', async () => {
    const clock = fakeClock();
    const journal = await make(clock);
    // Pod 7's stale rows (records absent, values not wanted at plan time).
    await journal.record([j(7, 'CNAME', 'alice', 'x.vercel.app'), j(7, 'CNAME', 'other', 'y.vercel.app')]);
    clock.tick(60_000);
    const plan = planSync({ desired: desired(['old.vercel.app']), zone: [{ type: 'A', name: '@', value: '203.0.113.1' }], journal: await journal.all() });
    expect(plan.dropJournal.map((r) => r.name).sort()).toEqual(['alice', 'other']);
    // Meanwhile the user switches back to x.vercel.app: applyPod journals it (same-pod upsert) and its PUT lands
    // right after the sync's confirming GET was answered.
    const s = server([A('@', '203.0.113.1')], async (z) => {
      if (z.some((r) => r.name === 'alice')) return;
      clock.tick(5);
      await journal.record([j(7, 'CNAME', 'alice', 'x.vercel.app')]);
      z.push(CN('alice', 'x.vercel.app'));
    });
    const res = await new SpaceshipDnsProvider(cfg, journal, s.impl, { clock: clock.now }).applySyncPlan(plan);
    expect(s.zone.some((z) => z.name === 'alice')).toBe(true);
    expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'x.vercel.app')]); // the truly stale row went
    expect(res).toEqual({ deleted: 0, dropped: 1 });
  });

  it('keeps a row re-asserted shortly before the listing started (its PUT may still be in flight)', async () => {
    const clock = fakeClock();
    const journal = await make(clock);
    await journal.record([j(7, 'CNAME', 'alice', 'x.vercel.app')]);
    clock.tick(60_000);
    const plan = planSync({ desired: desired(['old.vercel.app']), zone: [{ type: 'A', name: '@', value: '203.0.113.1' }], journal: await journal.all() });
    expect(plan.dropJournal).toHaveLength(1);
    // applyPod journals now, the sync lists a moment later, the PUT lands after the sync's GET.
    await journal.record([j(7, 'CNAME', 'alice', 'x.vercel.app')]);
    clock.tick(1_000);
    const s = server([A('@', '203.0.113.1')], async (z) => { if (!z.some((r) => r.name === 'alice')) z.push(CN('alice', 'x.vercel.app')); });
    const res = await new SpaceshipDnsProvider(cfg, journal, s.impl, { clock: clock.now }).applySyncPlan(plan);
    expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'x.vercel.app')]);
    expect(res.dropped).toBe(0);
  });

  it('skips a planned delete whose row was re-asserted after the listing started', async () => {
    const clock = fakeClock();
    const journal = await make(clock);
    await journal.record([j(7, 'CNAME', 'alice', 'old.vercel.app')]);
    clock.tick(60_000);
    const zone = [A('@', '203.0.113.1'), CN('alice', 'old.vercel.app')];
    const plan: Pick<SyncPlan, 'deletes' | 'dropJournal'> = planSync({ desired: desired(['new.vercel.app']), zone: zone.map((z) => ({ type: z.type, name: z.name, value: String(z.address ?? z.cname) })), journal: await journal.all() });
    expect(plan.deletes.map((r) => r.value)).toEqual(['old.vercel.app']);
    // The user switches back to old.vercel.app while the sync is listing.
    let fired = false;
    const s = server(zone, async () => { if (!fired) { fired = true; clock.tick(5); await journal.record([j(7, 'CNAME', 'alice', 'old.vercel.app')]); } });
    const res = await new SpaceshipDnsProvider(cfg, journal, s.impl, { clock: clock.now }).applySyncPlan(plan);
    expect(s.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'old.vercel.app')]);
    expect(res).toEqual({ deleted: 0, dropped: 0 });
  });

  it('still deletes and drops rows that were not re-asserted', async () => {
    const clock = fakeClock();
    const journal = await make(clock);
    await journal.record([j(7, 'CNAME', 'alice', 'old.vercel.app'), j(7, 'CNAME', 'other', 'y.vercel.app')]);
    clock.tick(60_000);
    const zone = [A('@', '203.0.113.1'), CN('alice', 'old.vercel.app')];
    const plan = planSync({ desired: desired(['new.vercel.app']), zone: zone.map((z) => ({ type: z.type, name: z.name, value: String(z.address ?? z.cname) })), journal: await journal.all() });
    const s = server(zone);
    const res = await new SpaceshipDnsProvider(cfg, journal, s.impl, { clock: clock.now }).applySyncPlan(plan);
    expect(res).toEqual({ deleted: 1, dropped: 1 });
    expect(s.zone.some((z) => z.name === 'alice')).toBe(false);
    expect(await journal.all()).toEqual([]);
  });
});
