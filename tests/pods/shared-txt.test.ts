import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, dnsRecords, pods, sharedTxt, users } from '@/db/schema';
import { banUser, takedown } from '@/lib/admin/moderation';
import { releasePod as adminRelease } from '@/lib/admin/pods';
import { releasePod as cronRelease } from '@/lib/cron/release';
import { runSync } from '@/lib/cron/sync';
import { DbJournal } from '@/lib/dns/journal';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { DnsError } from '@/lib/dns/types';
import { getPublicPod, listMyPods } from '@/lib/pods/queries';
import { deletePod } from '@/lib/pods/service';
import { sharedBusyMessage, SHARED_TXT_CHANGES_PER_HOUR, SHARED_TXT_MAX_CHARS, SHARED_TXT_MAX_VALUES, SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { syncSharedTxt } from '@/lib/pods/shared-sync';
import { addSharedTxt, removeSharedTxt } from '@/lib/pods/shared-txt';
import { ADMIN, DAY, makeDeps, mkPod, mkUser, NOW } from '../admin/helpers';
import { spaceshipServer, TXT } from '../cron/spaceship-server';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

const TOKEN = '4548a860cfcb9bfe65da';
const val = (domain: string, token = TOKEN) => `vc-domain-verify=${domain},${token}`;
const as = (u: { id: number; login: string }) => ({ id: u.id, login: u.login });
const rowsOf = (podId: number) => db.select().from(sharedTxt).where(eq(sharedTxt.podId, podId));

async function owner() {
  const u = await mkUser(db);
  const p = await mkPod(db, u.id);
  return { u, p, user: as(u) };
}

/** Fills the shared set with live values of other pods (rows only, as earlier adds would have left them). */
async function fill(n: number, valueOf: (name: string, i: number) => string = (name) => val(`${name}.podu.dev`)) {
  for (let i = 0; i < n; i++) {
    const { p } = await owner();
    await db.insert(sharedTxt).values({ podId: p.id, label: '_vercel', value: valueOf(p.name, i), createdAt: NOW, expiresAt: new Date(NOW.getTime() + DAY) });
  }
}

describe('addSharedTxt', () => {
  it('adds the value to the database and the shared set, audits it and shows it in My Pods and the public lookup', async () => {
    await db.delete(sharedTxt);
    const { p, user } = await owner();
    const r = await addSharedTxt(deps, user, p.name, 'vercel', `  ${val(`${p.name.toUpperCase()}.PODU.DEV`)}  `);
    const value = val(`${p.name}.podu.dev`);
    const expiresAt = new Date(NOW.getTime() + SHARED_TXT_TTL_DAYS * DAY).toISOString();
    expect(r).toEqual({ ok: true, status: 'active', value: { id: expect.any(Number), name: '_vercel.podu.dev', value, expiresAt } });
    expect(deps.dns.sharedValues('_vercel')).toEqual([value]);
    expect(deps.dns.shared.get('_vercel')?.get(value)).toBe(p.id);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'shared_txt_add'));
    expect(audit).toMatchObject({ userId: user.id, podName: p.name, after: { preset: 'vercel', label: '_vercel', value, expiresAt } });

    const [mine] = await listMyPods(deps, user);
    expect(mine.sharedTxt).toEqual([{ id: expect.any(Number), preset: 'vercel', name: '_vercel.podu.dev', value, expiresAt }]);
    expect((await getPublicPod(deps, p.name))?.verification).toEqual([{ name: '_vercel.podu.dev', value }]);
  });

  it('two pods adding at the same time both end up in the database and in DNS', async () => {
    await db.delete(sharedTxt);
    const a = await owner();
    const b = await owner();
    const [ra, rb] = await Promise.all([
      addSharedTxt(deps, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`)),
      addSharedTxt(deps, b.user, b.p.name, 'vercel', val(`www.${b.p.name}.podu.dev`)),
    ]);
    expect([ra.ok, rb.ok]).toEqual([true, true]);
    const want = [val(`${a.p.name}.podu.dev`), val(`www.${b.p.name}.podu.dev`)].sort();
    expect((await db.select({ v: sharedTxt.value }).from(sharedTxt)).map((r) => r.v).sort()).toEqual(want);
    expect(deps.dns.sharedValues('_vercel')).toEqual(want);
  });

  it("refuses another pod's domain, look-alikes and malformed values", async () => {
    const { p, user } = await owner();
    for (const v of [val(`evil${p.name}.podu.dev`), val(`${p.name}.podu.dev.evil.com`), val(`${p.name}-podu.dev`), `${val(`${p.name}.podu.dev`)} x`, `"${val(`${p.name}.podu.dev`)}"`]) {
      expect(await addSharedTxt(deps, user, p.name, 'vercel', v), v).toMatchObject({ ok: false, status: 400 });
    }
    expect(await addSharedTxt(deps, user, p.name, 'vercel', 'x'.repeat(5000))).toMatchObject({ ok: false, status: 400 });
    expect(await addSharedTxt(deps, user, p.name, 'netlify', val(`${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 400, error: 'Unknown verification type.' });
    expect(await rowsOf(p.id)).toEqual([]);
  });

  it('allows two values per pod, refuses a third and a duplicate', async () => {
    const { p, user } = await owner();
    expect(await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`))).toMatchObject({ ok: true });
    expect(await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 409, error: 'That value is already added.' });
    expect(await addSharedTxt(deps, user, p.name, 'vercel', val(`www.${p.name}.podu.dev`))).toMatchObject({ ok: true });
    expect(await addSharedTxt(deps, user, p.name, 'vercel', val(`api.${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('2 Vercel verification values') });
    expect(await rowsOf(p.id)).toHaveLength(2);
  });

  it('refuses when the set holds the most values, and never drops anyone else', async () => {
    await db.delete(sharedTxt);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fill(SHARED_TXT_MAX_VALUES);
    const before = (await db.select().from(sharedTxt)).map((r) => r.value).sort();
    const { p, user } = await owner();
    expect(await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`))).toEqual({ ok: false, status: 409, error: 'Vercel verification is busy right now. Try again in a day.' });
    expect(sharedBusyMessage('Vercel')).toBe('Vercel verification is busy right now. Try again in a day.');
    expect((await db.select().from(sharedTxt)).map((r) => r.value).sort()).toEqual(before);
    expect(warn).toHaveBeenCalledWith('Shared verification set is full', '_vercel', SHARED_TXT_MAX_VALUES, expect.any(Number));
    warn.mockRestore();
  });

  it('refuses when the values would pass the character cap', async () => {
    await db.delete(sharedTxt);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // 17 long values of about 220 characters each: under 20 values, near the 4,000-character cap.
    const long = (name: string, i: number) => val(`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(40)}${i % 10}.${name}.podu.dev`);
    await fill(17, long);
    const total = (await db.select().from(sharedTxt)).reduce((n, r) => n + r.value.length, 0);
    const { p, user } = await owner();
    const next = long(p.name, 0);
    expect(total).toBeLessThanOrEqual(SHARED_TXT_MAX_CHARS);
    expect(total + next.length).toBeGreaterThan(SHARED_TXT_MAX_CHARS);
    expect(await addSharedTxt(deps, user, p.name, 'vercel', next)).toMatchObject({ ok: false, status: 409, error: sharedBusyMessage('Vercel') });
    vi.restoreAllMocks();
    await db.delete(sharedTxt);
  });

  it('only the owner, only a live pod that points at a host, never a banned owner', async () => {
    const { p, user } = await owner();
    const other = as(await mkUser(db));
    expect(await addSharedTxt(deps, other, p.name, 'vercel', val(`${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 404 });
    const u2 = await mkUser(db);
    const ns = await mkPod(db, u2.id, { host: 'ns', records: { '@': { NS: ['ns1.example.net', 'ns2.example.net'] } } });
    expect(await addSharedTxt(deps, as(u2), ns.name, 'vercel', val(`${ns.name}.podu.dev`))).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('points at a host') });
    const a = await mkPod(db, u2.id, { host: 'server', records: { '@': { A: ['203.0.113.10'] } } });
    expect(await addSharedTxt(deps, as(u2), a.name, 'vercel', val(`${a.name}.podu.dev`))).toMatchObject({ ok: true });
    const down = await mkPod(db, u2.id, { status: 'suspended' });
    expect(await addSharedTxt(deps, as(u2), down.name, 'vercel', val(`${down.name}.podu.dev`))).toMatchObject({ ok: false, status: 403 });
    const going = await mkPod(db, u2.id, { status: 'deleting' });
    expect(await addSharedTxt(deps, as(u2), going.name, 'vercel', val(`${going.name}.podu.dev`))).toMatchObject({ ok: false, status: 409 });
    const banned = await mkUser(db, { bannedAt: NOW, banReason: 'spam' });
    const bp = await mkPod(db, banned.id);
    expect(await addSharedTxt(deps, as(banned), bp.name, 'vercel', val(`${bp.name}.podu.dev`))).toMatchObject({ ok: false, status: 403 });
    expect(await rowsOf(p.id)).toEqual([]);
    expect(user.id).not.toBe(other.id);
  });

  it('a reserved pod (not pointed yet) may add a value: it is published, survives the sync and stays when the pod is pointed', async () => {
    await db.delete(sharedTxt);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(NOW.getTime() + 14 * DAY) });
    const value = val(`${p.name}.podu.dev`);
    expect(await addSharedTxt(deps, as(u), p.name, 'vercel', value)).toMatchObject({ ok: true, status: 'active', value: { value } });
    expect(deps.dns.sharedValues('_vercel')).toEqual([value]);
    // The hourly reconcile and the expiry pass keep it: a reserved pod still publishes.
    await runSync(deps, {});
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(deps.dns.sharedValues('_vercel')).toEqual([value]);
    expect(await rowsOf(p.id)).toHaveLength(1);
    const [mine] = await listMyPods(deps, as(u));
    expect(mine.sharedTxt).toMatchObject([{ preset: 'vercel', value }]);
    // Pointed later: the value stays.
    await db.update(pods).set({ status: 'active', host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, reservedUntil: null }).where(eq(pods.id, p.id));
    await runSync(deps, {});
    expect(deps.dns.sharedValues('_vercel')).toEqual([value]);
  });

  it('a reserved pod whose owner is banned (row flag alone, pod still reserved) publishes nothing and the cron drops the row', async () => {
    await db.delete(sharedTxt);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(NOW.getTime() + 14 * DAY) });
    const value = val(`${p.name}.podu.dev`);
    expect(await addSharedTxt(deps, as(u), p.name, 'vercel', value)).toMatchObject({ ok: true });
    expect(deps.dns.sharedValues('_vercel')).toContain(value);
    await db.update(users).set({ bannedAt: NOW }).where(eq(users.id, u.id));
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    await runSync(deps, {});
    expect(await rowsOf(p.id)).toEqual([]);
    // A deleting reserved pod: no add.
    const q = await mkPod(db, (await mkUser(db)).id, { host: null, status: 'deleting', records: {} });
    const [qu] = await db.select().from(users).where(eq(users.id, q.userId));
    expect(await addSharedTxt(deps, as(qu), q.name, 'vercel', val(`${q.name}.podu.dev`))).toMatchObject({ ok: false, status: 409 });
  });

  it('a reserved pod that is taken down publishes nothing; one that is released loses its value', async () => {
    await db.delete(sharedTxt);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(NOW.getTime() + 14 * DAY) });
    const value = val(`${p.name}.podu.dev`);
    expect(await addSharedTxt(deps, as(u), p.name, 'vercel', value)).toMatchObject({ ok: true });
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, p.id));
    expect(await addSharedTxt(deps, as(u), p.name, 'vercel', val(`www.${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 403 });
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    await runSync(deps, {});
    expect(await rowsOf(p.id)).toEqual([]);

    const q = await mkPod(db, u.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(NOW.getTime() - 1) });
    const qv = val(`${q.name}.podu.dev`);
    expect(await addSharedTxt(deps, as(u), q.name, 'vercel', qv)).toMatchObject({ ok: true });
    const [row] = await db.select().from(pods).where(eq(pods.id, q.id));
    expect(await cronRelease(deps, row, 'unpointed')).toBe('released');
    expect(deps.dns.sharedValues('_vercel')).not.toContain(qv);
  });

  it('keeps the row on a temporary DNS failure (pending) and the sync cron writes it', async () => {
    const { p, user } = await owner();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    deps.dns.failNext(1);
    const r = await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`));
    expect(r).toMatchObject({ ok: true, status: 'pending' });
    expect(await rowsOf(p.id)).toHaveLength(1);
    expect(deps.dns.sharedValues('_vercel')).not.toContain(val(`${p.name}.podu.dev`));
    const s = await runSync(deps, { drift: true });
    expect(s.shared).toMatchObject({ synced: 1, failed: 0 });
    expect(deps.dns.sharedValues('_vercel')).toContain(val(`${p.name}.podu.dev`));
    vi.restoreAllMocks();
  });

  it('takes the row back out on a permanent refusal and tells the admin', async () => {
    const { p, user } = await owner();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.MAIL_ADMIN_TO = 'admin@example.com';
    deps.dns.applyShared = async () => { throw new DnsError('Name is held by a record Podu does not manage', false); };
    const r = await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`));
    delete process.env.MAIL_ADMIN_TO;
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("can't be added right now") });
    expect(await rowsOf(p.id)).toEqual([]);
    expect((await db.select().from(auditLog).where(eq(auditLog.podName, p.name))).map((a) => a.action)).toEqual(['shared_txt_add', 'shared_txt_add_failed']);
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual(['Shared verification set not written: _vercel.podu.dev']);
    vi.restoreAllMocks();
  });

  it('counts adds and removals toward their own hourly limit', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    for (let i = 0; i < SHARED_TXT_CHANGES_PER_HOUR / 2; i++) {
      const r = await addSharedTxt(deps, as(u), p.name, 'vercel', val(`${p.name}.podu.dev`));
      expect(r.ok).toBe(true);
      if (r.ok) expect(await removeSharedTxt(deps, as(u), p.name, r.value.id)).toEqual({ ok: true, status: 'removed' });
    }
    expect(await addSharedTxt(deps, as(u), p.name, 'vercel', val(`${p.name}.podu.dev`))).toMatchObject({ ok: false, status: 429 });
  });
});

describe('removeSharedTxt', () => {
  it('removes the value from the database and DNS, owner only', async () => {
    const { p, user } = await owner();
    const r = await addSharedTxt(deps, user, p.name, 'vercel', val(`${p.name}.podu.dev`));
    if (!r.ok) throw new Error('add failed');
    const other = as(await mkUser(db));
    expect(await removeSharedTxt(deps, other, p.name, r.value.id)).toMatchObject({ ok: false, status: 404 });
    const { p: p2, user: u2 } = await owner();
    expect(await removeSharedTxt(deps, u2, p2.name, r.value.id)).toMatchObject({ ok: false, status: 404 });
    expect(deps.dns.sharedValues('_vercel')).toContain(r.value.value);
    expect(await removeSharedTxt(deps, user, p.name, r.value.id)).toEqual({ ok: true, status: 'removed' });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(r.value.value);
    expect(await rowsOf(p.id)).toEqual([]);
    const [a] = (await db.select().from(auditLog).where(eq(auditLog.action, 'shared_txt_remove'))).filter((x) => x.podName === p.name);
    expect(a).toMatchObject({ podName: p.name, before: { label: '_vercel', value: r.value.value } });
  });
});

describe('expiry and lifecycle', () => {
  async function added(d = deps) {
    const { u, p, user } = await owner();
    const r = await addSharedTxt(d, user, p.name, 'vercel', val(`${p.name}.podu.dev`));
    if (!r.ok) throw new Error(r.error);
    return { u, p, user, value: r.value.value };
  }

  it('the sync cron removes expired values and rewrites the set', async () => {
    await db.delete(sharedTxt);
    const { p, value } = await added();
    const keep = await added();
    await db.update(sharedTxt).set({ expiresAt: new Date(NOW.getTime() + 20 * DAY) }).where(eq(sharedTxt.podId, keep.p.id));
    const later = { ...deps, now: () => new Date(NOW.getTime() + (SHARED_TXT_TTL_DAYS + 1) * DAY) };
    const s = await runSync(later, {});
    expect(s.shared).toEqual({ removed: 1, synced: 1, failed: 0, busy: 0, skipped: 0 });
    expect(await rowsOf(p.id)).toEqual([]);
    expect(deps.dns.sharedValues('_vercel')).toEqual([keep.value]);
    const [a] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'shared_txt_expire'), eq(auditLog.podName, p.name)));
    expect(a).toMatchObject({ actor: 'system', podName: p.name, before: { label: '_vercel', value, expired: true } });
    expect(value).not.toBe(keep.value);
  });

  it('deleting the pod removes its value', async () => {
    const { p, user, value } = await added();
    expect(await deletePod(deps, user, p.name)).toEqual({ ok: true, status: 'deleted' });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    expect(await rowsOf(p.id)).toEqual([]);
  });

  it('a delete left to the cron (DNS failed) still removes the value, and the cron finishes', async () => {
    const { p, user, value } = await added();
    const real = deps.dns.deletePod.bind(deps.dns);
    deps.dns.deletePod = async () => { throw new DnsError('down', true); };
    expect(await deletePod(deps, user, p.name)).toEqual({ ok: true, status: 'deleting' });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    deps.dns.deletePod = real;
    await runSync(deps, {});
    expect(await db.select().from(pods).where(eq(pods.id, p.id))).toEqual([]);
  });

  it('a takedown removes the value', async () => {
    const { p, value } = await added();
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'phishing page', ban: false })).toEqual({ ok: true });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    expect(await rowsOf(p.id)).toEqual([]);
  });

  it("a ban removes the values of all the owner's pods", async () => {
    const { u, p, value } = await added();
    const p2 = await mkPod(db, u.id);
    const r2 = await addSharedTxt(deps, as(u), p2.name, 'vercel', val(`${p2.name}.podu.dev`));
    expect(r2.ok).toBe(true);
    expect(await banUser(deps, ADMIN, u.id, 'spam everywhere')).toEqual({ ok: true });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    expect(deps.dns.sharedValues('_vercel')).not.toContain(val(`${p2.name}.podu.dev`));
    expect(await rowsOf(p.id)).toEqual([]);
    expect(await rowsOf(p2.id)).toEqual([]);
  });

  it('an admin release and a cron release remove the value', async () => {
    const a = await added();
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, a.p.id));
    expect(await adminRelease(deps, ADMIN, a.p.name, 'Checked by hand')).toEqual({ ok: true });
    expect(deps.dns.sharedValues('_vercel')).not.toContain(a.value);
    const b = await added();
    const [row] = await db.select().from(pods).where(eq(pods.id, b.p.id));
    expect(await cronRelease(deps, row, 'inactive')).toBe('released');
    expect(deps.dns.sharedValues('_vercel')).not.toContain(b.value);
  });

  it('a value whose pod stopped publishing is never written, and the cron clears its row', async () => {
    const { p, value } = await added();
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, p.id));
    expect(await syncSharedTxt(deps, '_vercel')).toBe('ok');
    expect(deps.dns.sharedValues('_vercel')).not.toContain(value);
    await runSync(deps, {});
    expect(await rowsOf(p.id)).toEqual([]);
  });
});

describe('on Spaceship with the database journal', () => {
  const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.example/api/v1', dryRun: false };
  const HAND = val('example.com', '0d2cc53b3d3dfdcdaf4b');

  it('journals each value to its pod, leaves a hand-made value alone, and removes the value with the pod', async () => {
    await db.delete(sharedTxt);
    await db.delete(dnsRecords);
    const server = spaceshipServer([TXT('_vercel', HAND)]);
    const clock = () => NOW;
    const sd = { ...deps, dns: new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock }) };
    const a = await owner();
    const b = await owner();
    const [ra, rb] = await Promise.all([
      addSharedTxt(sd, a.user, a.p.name, 'vercel', val(`${a.p.name}.podu.dev`)),
      addSharedTxt(sd, b.user, b.p.name, 'vercel', val(`${b.p.name}.podu.dev`)),
    ]);
    // One writer holds the set; the other add is either written by it (its next round) or answered as pending.
    expect([ra.ok, rb.ok]).toEqual([true, true]);
    const zoneValues = () => server.zone.filter((z) => z.name === '_vercel').map((z) => z.value).sort();
    expect(zoneValues()).toEqual([HAND, val(`${a.p.name}.podu.dev`), val(`${b.p.name}.podu.dev`)].sort());
    const journal = (await db.select().from(dnsRecords)).map((r) => [r.podId, r.name, r.value]).sort();
    expect(journal).toEqual([[a.p.id, '_vercel', val(`${a.p.name}.podu.dev`)], [b.p.id, '_vercel', val(`${b.p.name}.podu.dev`)]].sort());

    expect(await deletePod(sd, a.user, a.p.name)).toEqual({ ok: true, status: 'deleted' });
    expect(zoneValues()).toEqual([HAND, val(`${b.p.name}.podu.dev`)].sort());
    const s = await runSync(sd, { drift: true });
    expect(s.drift).toMatchObject({ capped: false, deleted: 0, dropped: 0 });
    expect(zoneValues()).toEqual([HAND, val(`${b.p.name}.podu.dev`)].sort());
  });
});
