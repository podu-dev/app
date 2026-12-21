/**
 * Two saves of the same records while DNS is slow: the first save's DNS change is refused only after the second save
 * landed. The refusal must not restore the old records over the second save (point_seq tells the two saves apart).
 */
import { beforeAll, expect, it, vi } from 'vitest';
vi.mock('@/lib/deps', () => ({ getDeps: () => null }));
vi.mock('@/auth', () => ({ auth: async () => null }));
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DnsError } from '@/lib/dns/types';
import { pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { claimPod, updatePod, type Deps } from '@/lib/pods/service';

const MIN = 60_000;
// The refused call's half-made change: the A record set holds an older address.
const staleA = (ip: string) => (sets: Sets) => sets.map((x) => (x.type === 'A' ? { ...x, values: [ip] } : x));
let db: Db;
let now = new Date('2027-04-01T12:00:00Z');
beforeAll(async () => {
  db = await createTestDb();
});

type Sets = Parameters<FakeDnsProvider['applyPod']>[2];
/**
 * The first DNS write waits for release(), may leave `stale` behind (a half-made change), then is refused. Later
 * writes go through, except the ones numbered in `failing`, which fail retryably.
 */
function slowFirstRefusal(dns: FakeDnsProvider, opts: { stale?: (sets: Sets) => Sets; failing?: number[] } = {}) {
  const orig = dns.applyPod.bind(dns);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const state = { calls: 0 };
  dns.applyPod = (async (...args: Parameters<typeof orig>) => {
    const call = ++state.calls;
    if (call === 1) {
      await gate;
      if (opts.stale) await orig(args[0], args[1], opts.stale(args[2]));
      throw new DnsError('refused', false);
    }
    if (opts.failing?.includes(call)) throw new DnsError('busy', true);
    return orig(...args);
  }) as typeof dns.applyPod;
  return { state, release: () => release(), started: async () => { while (state.calls === 0) await new Promise((r) => setTimeout(r, 5)); } };
}

async function newUser(id: number, login: string) {
  await db.insert(users).values({ id, login, ghCreatedAt: new Date(now.getTime() - 400 * 86_400_000) });
  return { id, login };
}

it('a pointed pod keeps the second identical save, and DNS left half-changed by the refusal is applied again', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = await newUser(99_101, 'samesave');
  expect(await claimPod(deps, user, { name: 'samesave' })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, 'samesave', { host: 'server', target: '8.8.4.80' })).toMatchObject({ ok: true });
  now = new Date(now.getTime() + 10 * MIN);

  const slow = slowFirstRefusal(dns, { stale: staleA('8.8.4.80') });
  const first = updatePod(deps, user, 'samesave', { host: 'server', target: '8.8.4.81' });
  await slow.started();
  now = new Date(now.getTime() + MIN);
  expect(await updatePod(deps, user, 'samesave', { host: 'server', target: '8.8.4.81' })).toMatchObject({ ok: true, status: 'active' });
  slow.release();
  expect(await first).toMatchObject({ ok: false, status: 409 });

  const [p] = await db.select().from(pods).where(eq(pods.name, 'samesave'));
  expect({ A: p.records['@'].A, status: p.status, dnsError: p.dnsError }).toEqual({ A: ['8.8.4.81'], status: 'active', dnsError: null });
  expect(dns.sets.find((x) => x.relativeName === 'samesave' && x.type === 'A')?.values).toEqual(['8.8.4.81']);
  expect(slow.state.calls).toBe(3); // the refused save, the second save, the repair
});

it('when the repair cannot reach DNS either, the pod is left pending with a retryable error for the sync', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = await newUser(99_104, 'repairfail');
  expect(await claimPod(deps, user, { name: 'repairfail' })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, 'repairfail', { host: 'server', target: '8.8.4.70' })).toMatchObject({ ok: true });
  now = new Date(now.getTime() + 10 * MIN);

  const slow = slowFirstRefusal(dns, { stale: staleA('8.8.4.70'), failing: [3] });
  const first = updatePod(deps, user, 'repairfail', { host: 'server', target: '8.8.4.71' });
  await slow.started();
  now = new Date(now.getTime() + MIN);
  expect(await updatePod(deps, user, 'repairfail', { host: 'server', target: '8.8.4.71' })).toMatchObject({ ok: true, status: 'active' });
  slow.release();
  expect(await first).toMatchObject({ ok: false, status: 409 });

  const [p] = await db.select().from(pods).where(eq(pods.name, 'repairfail'));
  expect({ A: p.records['@'].A, status: p.status, dnsError: p.dnsError }).toEqual({ A: ['8.8.4.71'], status: 'pending', dnsError: 'busy' });
});

it('a refused save with no later save still restores the old records', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = await newUser(99_102, 'loneref');
  expect(await claimPod(deps, user, { name: 'loneref' })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, 'loneref', { host: 'server', target: '8.8.4.90' })).toMatchObject({ ok: true });
  now = new Date(now.getTime() + 10 * MIN);

  const slow = slowFirstRefusal(dns);
  const first = updatePod(deps, user, 'loneref', { host: 'server', target: '8.8.4.91' });
  await slow.started();
  slow.release();
  expect(await first).toMatchObject({ ok: false, status: 409 });
  const [p] = await db.select().from(pods).where(eq(pods.name, 'loneref'));
  expect({ A: p.records['@'].A, status: p.status, dnsError: p.dnsError }).toEqual({ A: ['8.8.4.90'], status: 'pending', dnsError: 'refused' });
});

it('a reserved pod keeps the second identical TXT save', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = await newUser(99_103, 'samersv');
  expect(await claimPod(deps, user, { name: 'samersv' })).toMatchObject({ ok: true });
  now = new Date(now.getTime() + 10 * MIN);
  const txt = [{ preset: 'atproto' as const, value: 'did=did:plc:abc' }];

  const slow = slowFirstRefusal(dns);
  const first = updatePod(deps, user, 'samersv', { txt });
  await slow.started();
  now = new Date(now.getTime() + MIN);
  expect(await updatePod(deps, user, 'samersv', { txt })).toEqual({ ok: true, status: 'reserved' });
  slow.release();
  expect(await first).toMatchObject({ ok: false, status: 409 });

  const [p] = await db.select().from(pods).where(eq(pods.name, 'samersv'));
  expect(p.status).toBe('reserved');
  expect(p.dnsError).toBeNull();
  expect(JSON.stringify(p.records)).toContain('did=did:plc:abc');
});
