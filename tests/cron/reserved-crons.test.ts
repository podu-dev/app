import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { runSync } from '@/lib/cron/sync';
import { runScan } from '@/lib/cron/scan';
import { runInactive } from '@/lib/cron/inactive';
import { planSync } from '@/lib/dns/plan';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { toRecordSets } from '@/lib/pods/records';
import { updatePod, type Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { daysAgo, mkPod, mkUser, NOW, podById } from './helpers';

const UNTIL = new Date(NOW.getTime() + 10 * 86_400_000);
const RESERVED = { host: null, records: {}, status: 'reserved', reservedUntil: UNTIL, createdAt: daysAgo(4) };

let db: Db;
let dns: FakeDnsProvider;
let deps: Deps;
beforeEach(async () => {
  db = await createTestDb();
  dns = new FakeDnsProvider();
  deps = { db, dns, mailer: new RecordingMailer(), now: () => NOW };
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('sync and reserved pods', () => {
  it('a reserved pod with nothing waiting costs no provider call and stays reserved', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, RESERVED);
    const s = await runSync(deps, {});
    expect(s.reserved).toEqual({ tried: 0, done: 0, failed: 0 });
    expect(dns.calls).toEqual([]);
    expect(await podById(db, p.id)).toMatchObject({ status: 'reserved', dnsSyncedAt: null });
  });

  it('a reserved pod whose TXT write failed is re-applied, stays reserved, dns_synced_at stays unset', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _atproto: { TXT: ['did=did:plc:x'] } }, dnsError: 'Simulated DNS failure' });
    const s = await runSync(deps, {});
    expect(s.reserved).toEqual({ tried: 1, done: 1, failed: 0 });
    expect(dns.sets).toEqual([{ relativeName: `_atproto.${p.name}`, type: 'TXT', values: ['did=did:plc:x'], podId: p.id }]);
    expect(await podById(db, p.id)).toMatchObject({ status: 'reserved', dnsError: null, dnsSyncedAt: null, reservedUntil: UNTIL });
  });

  it('a failed retry keeps the error; a permanent one is not retried again', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['v'] } }, dnsError: 'timeout' });
    dns.failAfterWrites(0, false);
    expect((await runSync(deps, {})).reserved).toEqual({ tried: 1, done: 0, failed: 1 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'reserved', dnsError: 'permanent: Simulated partial DNS failure' });
    expect((await runSync(deps, {})).reserved).toEqual({ tried: 0, done: 0, failed: 0 });
  });

  it('the drift planner keeps a reserved pod\'s TXT records (they are wanted)', () => {
    const name = 'resv';
    const desired = new Map([[7, { name, status: 'reserved', sets: toRecordSets(name, { _x: { TXT: ['v'] } }) }]]);
    const zone = [{ type: 'TXT', name: `_x.${name}`, value: 'v' }];
    const journal = [{ podId: 7, type: 'TXT', name: `_x.${name}`, value: 'v' }];
    const plan = planSync({ desired, zone, journal } as Parameters<typeof planSync>[0]);
    expect(plan.deletes).toEqual([]);
    expect(plan.reapply).toEqual([]);
  });
});

// A retry applies the records it read only if the pod still holds them (re-checked just before the
// provider call), and a stale apply that lost to an owner's edit during the call is repaired with the pod's current
// records. The owner's pointing is never undone (reserved and pending retries alike).
describe('sync retries never undo an owner edit', () => {
  const POINT = { host: 'server' as const, target: '8.8.8.8' };
  const typesOf = (id: number) => dns.sets.filter((x) => x.podId === id).map((x) => `${x.type} ${x.relativeName}`).sort();
  const login = (u: { id: number; login: string }) => ({ id: u.id, login: u.login });

  /** Runs `edit` once, when the sync's applyPod for `onId` starts (before the provider writes anything). */
  function interleave(onId: number, edit: () => Promise<unknown>) {
    const orig = dns.applyPod.bind(dns);
    let fired = false;
    vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
      if (id === onId && !fired) {
        fired = true;
        await edit();
      }
      return orig(id, name, sets);
    });
    return () => fired;
  }

  it('reserved: a pointing that lands while an earlier pod is applied is not overwritten (re-check before apply)', async () => {
    const u = await mkUser(db);
    const first = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['a'] } }, dnsError: 'timeout', updatedAt: daysAgo(2) });
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['b'] } }, dnsError: 'timeout', updatedAt: daysAgo(1) });
    const fired = interleave(first.id, async () => expect(await updatePod(deps, login(u), p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    const s = await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(s.reserved).toEqual({ tried: 1, done: 1, failed: 0 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', records: { '@': { A: ['8.8.8.8'] } } });
    expect(typesOf(p.id)).toEqual([`A ${p.name}`]);
  });

  it('reserved: a pointing that lands during the stale apply is re-applied afterwards (repair)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['b'] } }, dnsError: 'timeout' });
    const fired = interleave(p.id, async () => expect(await updatePod(deps, login(u), p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', dnsError: null, records: { '@': { A: ['8.8.8.8'] } } });
    expect(typesOf(p.id)).toEqual([`A ${p.name}`]);
  });

  it('pending: an owner edit that lands while an earlier pod is applied is not overwritten (re-check before apply)', async () => {
    const u = await mkUser(db);
    const first = await mkPod(db, u.id, { status: 'pending', updatedAt: daysAgo(2) });
    const p = await mkPod(db, u.id, { status: 'pending', dnsError: 'timeout', updatedAt: daysAgo(1) });
    const fired = interleave(first.id, async () => expect(await updatePod(deps, login(u), p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    const s = await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(s.pending).toMatchObject({ tried: 1, active: 1 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', records: { '@': { A: ['8.8.8.8'] } } });
    expect(typesOf(p.id)).toEqual([`A ${p.name}`]);
  });

  it('pending: an owner edit that lands during the stale apply is re-applied afterwards (repair)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending', dnsError: 'timeout' });
    const fired = interleave(p.id, async () => expect(await updatePod(deps, login(u), p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    const s = await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(s.pending).toMatchObject({ tried: 1, skipped: 1 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', records: { '@': { A: ['8.8.8.8'] } } });
    expect(typesOf(p.id)).toEqual([`A ${p.name}`]);
  });

  it('a pod deleted by its owner during the stale apply keeps nothing in DNS', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['b'] } }, dnsError: 'timeout' });
    const { deletePod } = await import('@/lib/pods/service');
    interleave(p.id, async () => expect(await deletePod(deps, login(u), p.name)).toEqual({ ok: true, status: 'deleted' }));
    await runSync(deps, {});
    expect(await podById(db, p.id)).toBeUndefined();
    expect(typesOf(p.id)).toEqual([]);
  });
});

describe('scan and inactive skip reserved pods', () => {
  it('runScan never picks a reserved pod', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, RESERVED);
    const net = vi.fn(async () => new Response(null, { status: 200 }));
    expect(await runScan(deps, { fetch: net as unknown as typeof fetch })).toMatchObject({ scanned: 0 });
    expect(net).not.toHaveBeenCalled();
    expect(await podById(db, p.id)).toMatchObject({ status: 'reserved', lastScan: null });
  });

  it('runInactive never warns or releases a reserved pod', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, brokenSince: daysAgo(200), inactiveWarnedAt: daysAgo(30) });
    expect(await runInactive(deps)).toMatchObject({ warned: 0, released: 0 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'reserved' });
  });
});
