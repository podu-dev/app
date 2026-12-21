import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { nsRequests, pods, sharedTxt, sharedTxtSync } from '@/db/schema';
import { banUser } from '@/lib/admin/moderation';
import { approveNsRequest } from '@/lib/admin/requests';
import { runSync } from '@/lib/cron/sync';
import { DnsError, type SharedFence, type SharedValue } from '@/lib/dns/types';
import { deletePod } from '@/lib/pods/service';
import { bumpSharedVersion, SHARED_ALERT_EVERY_MS, SHARED_LEASE_MS, syncSharedTxt } from '@/lib/pods/shared-sync';
import { addSharedTxt, removeSharedTxt } from '@/lib/pods/shared-txt';
import { ADMIN, DAY, daysAgo, makeDeps, mkPod, mkUser, NOW } from '../admin/helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  deps = makeDeps(db);
  await db.delete(sharedTxt);
  await db.delete(sharedTxtSync);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MAIL_ADMIN_TO;
});

const TOKEN = '4548a860cfcb9bfe65da';
const val = (name: string) => `vc-domain-verify=${name}.podu.dev,${TOKEN}`;
const as = (u: { id: number; login: string }) => ({ id: u.id, login: u.login });
async function owner() {
  const u = await mkUser(db);
  const p = await mkPod(db, u.id);
  return { u, p, user: as(u) };
}
/** A row and its version bump, as an add commits them. */
async function addRow(podId: number, value: string) {
  await db.transaction(async (tx) => {
    await tx.insert(sharedTxt).values({ podId, label: '_vercel', value, createdAt: NOW, expiresAt: new Date(NOW.getTime() + DAY) });
    await bumpSharedVersion(tx, '_vercel');
  });
}
const syncRow = async () => (await db.select().from(sharedTxtSync).where(eq(sharedTxtSync.label, '_vercel')))[0];

describe('lease', () => {
  it('a second sync while the first writes answers busy, and the first writes the newer change in its next round', async () => {
    const a = await owner();
    const b = await owner();
    await addRow(a.p.id, val(a.p.name));
    const real = deps.dns.applyShared.bind(deps.dns);
    const seen: string[][] = [];
    let inner: unknown;
    deps.dns.applyShared = async (label: string, values: SharedValue[], stillMine: SharedFence) => {
      seen.push(values.map((v) => v.value));
      if (seen.length === 1) {
        // Another add commits and tries to write while this one holds the set.
        await addRow(b.p.id, val(b.p.name));
        inner = await syncSharedTxt(deps, '_vercel');
      }
      return real(label, values, stillMine);
    };
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(inner).toBe('busy');
    expect(seen).toEqual([[val(a.p.name)], [val(a.p.name), val(b.p.name)]]);
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(a.p.name), val(b.p.name)].sort());
    expect(await syncRow()).toMatchObject({ version: 2, appliedVersion: 2, leaseOwner: null, leaseUntil: null });
  });

  it('two syncs at once: both changes end up in DNS', async () => {
    const a = await owner();
    const b = await owner();
    await addRow(a.p.id, val(a.p.name));
    await addRow(b.p.id, val(b.p.name));
    const rs = await Promise.all([syncSharedTxt(deps, '_vercel'), syncSharedTxt(deps, '_vercel')]);
    expect(rs).toContain('ok');
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(a.p.name), val(b.p.name)].sort());
  });

  it('a lease left by a dead writer is taken once it expires, and the cron picks the label up', async () => {
    const a = await owner();
    await addRow(a.p.id, val(a.p.name));
    await db.update(sharedTxtSync).set({ leaseOwner: 'dead', leaseUntil: new Date(NOW.getTime() + SHARED_LEASE_MS) });
    expect(await syncSharedTxt(deps, '_vercel')).toBe('busy');
    expect((await runSync(deps, {})).shared).toMatchObject({ busy: 1, synced: 0 });
    const later = { ...deps, now: () => new Date(NOW.getTime() + SHARED_LEASE_MS + 1) };
    expect((await runSync(later, {})).shared).toMatchObject({ synced: 1 });
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(a.p.name)]);
    expect(await syncRow()).toMatchObject({ appliedVersion: 1, leaseOwner: null });
  });

  it('a writer whose lease expired mid-run and was taken stops, bumps the version, and the cron rewrites', async () => {
    const a = await owner();
    await addRow(a.p.id, val(a.p.name));
    const real = deps.dns.applyShared.bind(deps.dns);
    deps.dns.applyShared = async (label: string, values: SharedValue[], stillMine: SharedFence) => {
      await db.update(sharedTxtSync).set({ leaseOwner: 'other', leaseUntil: new Date(NOW.getTime() + 1000) });
      return real(label, values, stillMine);
    };
    expect(await syncSharedTxt(deps, '_vercel')).toBe('busy');
    expect(await syncRow()).toMatchObject({ version: 2, appliedVersion: 0, leaseOwner: 'other' });
    deps.dns.applyShared = real;
    const later = { ...deps, now: () => new Date(NOW.getTime() + 2000) };
    expect((await runSync(later, {})).shared).toMatchObject({ synced: 1 });
    expect(await syncRow()).toMatchObject({ version: 2, appliedVersion: 2, leaseOwner: null });
  });

  it('a failed write releases the lease and leaves the label for the cron', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await owner();
    await addRow(a.p.id, val(a.p.name));
    deps.dns.failNext(1);
    expect(await syncSharedTxt(deps, '_vercel')).toBeInstanceOf(DnsError);
    expect(await syncRow()).toMatchObject({ version: 1, appliedVersion: 0, leaseOwner: null });
    expect((await runSync(deps, {})).shared).toMatchObject({ synced: 1 });
    expect(deps.dns.sharedValues('_vercel')).toEqual([val(a.p.name)]);
  });
});

describe('lease clock', () => {
  it('without an injected clock the lease is stamped with the database clock and lasts SHARED_LEASE_MS', async () => {
    const live = { ...deps, now: undefined };
    let seen: unknown;
    const real = deps.dns.applyShared.bind(deps.dns);
    live.dns.applyShared = async (label: string, values: SharedValue[], stillMine: SharedFence) => {
      const [row] = await db.execute(sql`select extract(epoch from (lease_until - now())) * 1000 as ms from shared_txt_sync where label = '_vercel'`).then((r) => (r as unknown as { rows: { ms: number }[] }).rows);
      seen = Number(row.ms);
      expect(stillMine()).toBe(true);
      return real(label, values, stillMine);
    };
    expect(await syncSharedTxt(live, '_vercel')).toBe('ok');
    expect(seen).toBeGreaterThan(SHARED_LEASE_MS - 5000);
    expect(seen).toBeLessThanOrEqual(SHARED_LEASE_MS);
  });
});

describe('no database transaction is open during a DNS call', () => {
  it('the provider can run a query on the (single) connection from inside every shared write', async () => {
    // PGlite runs one transaction at a time: a query from outside an open transaction waits for it to end.
    const real = deps.dns.applyShared.bind(deps.dns);
    const probes: string[] = [];
    deps.dns.applyShared = async (label: string, values: SharedValue[], stillMine: SharedFence) => {
      const q = db.execute(sql`select 1`).then(() => 'ran');
      probes.push(await Promise.race([q, new Promise<string>((r) => setTimeout(() => r('blocked'), 1000))]));
      return real(label, values, stillMine);
    };
    const { p, user } = await owner();
    const r = await addSharedTxt(deps, user, p.name, 'vercel', val(p.name));
    if (!r.ok) throw new Error(r.error);
    expect(await removeSharedTxt(deps, user, p.name, r.value.id)).toEqual({ ok: true, status: 'removed' });
    expect((await addSharedTxt(deps, user, p.name, 'vercel', val(p.name))).ok).toBe(true);
    await runSync(deps, { drift: true });
    expect(await deletePod(deps, user, p.name)).toEqual({ ok: true, status: 'deleted' });
    expect(probes.length).toBeGreaterThanOrEqual(4);
    expect(probes.every((x) => x === 'ran')).toBe(true);
  });
});

describe('admin mail on a permanent refusal', () => {
  it('goes out at most once per label per day', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.MAIL_ADMIN_TO = 'admin@example.com';
    const a = await owner();
    await addRow(a.p.id, val(a.p.name));
    deps.dns.applyShared = async () => { throw new DnsError('Name is held by a record Podu does not manage', false); };
    for (let i = 0; i < 3; i++) expect(await syncSharedTxt(deps, '_vercel')).toMatchObject({ retryable: false });
    await runSync(deps, { drift: true });
    expect(deps.mailer.sent).toHaveLength(1);
    const later = { ...deps, now: () => new Date(NOW.getTime() + SHARED_ALERT_EVERY_MS + 1) };
    await syncSharedTxt(later, '_vercel');
    await syncSharedTxt(later, '_vercel');
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual(['Shared verification set not written: _vercel.podu.dev', 'Shared verification set not written: _vercel.podu.dev']);
  });
});

describe('lifecycle', () => {
  it('a ban goes on with every pod when the shared removal fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const u = await mkUser(db);
    const p1 = await mkPod(db, u.id);
    const p2 = await mkPod(db, u.id);
    await addRow(p1.id, val(p1.name));
    await addRow(p2.id, val(p2.name));
    deps.dns.applyShared = async () => { throw new TypeError('boom'); };
    expect(await banUser(deps, ADMIN, u.id, 'spam everywhere')).toEqual({ ok: true });
    expect(deps.dns.calls).toEqual(expect.arrayContaining([`deletePod:${p1.id}`, `deletePod:${p2.id}`]));
    expect((await db.select().from(pods).where(eq(pods.userId, u.id))).map((p) => p.status)).toEqual(['suspended', 'suspended']);
    expect(console.error).toHaveBeenCalledWith('Shared verification removal failed, left for the sync', 'TypeError');
  });

  it('an approved switch to NS removes the values', async () => {
    const { p, user } = await owner();
    const r = await addSharedTxt(deps, user, p.name, 'vercel', val(p.name));
    expect(r.ok).toBe(true);
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: true });
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.podId, p.id))).toEqual([]);
    expect(deps.dns.sharedValues('_vercel')).toEqual([]);
  });

  it('a pod that no longer points at a host publishes nothing, and the cron clears its row', async () => {
    const { p, user } = await owner();
    expect((await addSharedTxt(deps, user, p.name, 'vercel', val(p.name))).ok).toBe(true);
    await db.update(pods).set({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }).where(eq(pods.id, p.id));
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(deps.dns.sharedValues('_vercel')).toEqual([]);
    expect((await runSync(deps, {})).shared).toMatchObject({ removed: 1 });
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.podId, p.id))).toEqual([]);
  });
});
