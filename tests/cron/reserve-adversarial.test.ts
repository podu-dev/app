import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, pods, users } from '@/db/schema';
import { runReserveCron } from '@/lib/cron/reserve';
import { releasePod } from '@/lib/cron/release';
import { takedown } from '@/lib/admin/moderation';
import { restorePod } from '@/lib/admin/pods';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { claimPod, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { DAY, mkUser, nm, NOW } from './helpers';

// Adversarial cases for the reserve/release cron (stale reads, journal, restore, missing address).
const ADMIN = { id: 1, login: 'boss' };
const at = (ms: number) => new Date(NOW.getTime() + ms);

let db: Db;
let dns: FakeDnsProvider;
let mailer: RecordingMailer;
let clock: Date;
let deps: Deps;
beforeEach(async () => {
  db = await createTestDb();
  dns = new FakeDnsProvider();
  mailer = new RecordingMailer();
  clock = NOW;
  deps = { db, dns, mailer, now: () => clock, reservedCacheMs: 0 };
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function claimed(over: Partial<typeof users.$inferInsert> = {}): Promise<{ user: SessionUser; name: string }> {
  const u = await mkUser(db, over);
  const user = { id: u.id, login: u.login };
  const name = nm('adv');
  expect(await claimPod(deps, user, { name })).toMatchObject({ ok: true, status: 'reserved' });
  return { user, name };
}
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];

describe('reserve cron: adversarial', () => {
  it('a pod pointed after the cron read it is not released on the stale read (DNS and row kept, no mail)', async () => {
    const { user, name } = await claimed();
    clock = at(14 * DAY);
    const stale = await row(name);
    expect(await updatePod(deps, user, name, { host: 'vercel', target: 'cname.vercel-dns.com' })).toEqual({ ok: true, status: 'active' });
    const before = mailer.sent.length;
    expect(await releasePod(deps, stale, 'unpointed')).toBe('skipped');
    expect(await row(name)).toMatchObject({ status: 'active' });
    expect(dns.sets.filter((s) => s.podId === stale.id).length).toBeGreaterThan(0);
    expect(mailer.sent.length).toBe(before + 0);
  });

  it('a reserved pod whose TXT removal failed (records {}, dns_error set) still gets its journal records deleted', async () => {
    const { user, name } = await claimed();
    await updatePod(deps, user, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] });
    const id = (await row(name)).id;
    expect(dns.sets.filter((s) => s.podId === id)).toHaveLength(1);
    // The owner removes the TXT but the provider fails retryably: records {} with dns_error, record still in DNS.
    dns.failNext(1);
    await updatePod(deps, user, name, { txt: [] });
    const r = await row(name);
    expect(r.records).toEqual({});
    expect(r.dnsError).not.toBeNull();
    clock = at(14 * DAY);
    expect((await runReserveCron(deps)).released).toBe(1);
    expect(dns.sets.filter((s) => s.podId === id)).toEqual([]);
  });

  it('a restore after a takedown gives a fresh clock: no release at the old day 14, reminders again from the new clock', async () => {
    const { name } = await claimed();
    clock = at(8 * DAY);
    expect((await runReserveCron(deps)).reminded7).toBe(1);
    expect(await takedown(deps, ADMIN, { podName: name, note: 'check', ban: false })).toEqual({ ok: true });
    clock = at(10 * DAY);
    expect(await restorePod(deps, ADMIN, name, 'Checked by hand')).toMatchObject({ ok: true, status: 'reserved' });
    expect(await row(name)).toMatchObject({ status: 'reserved', reservedUntil: at(24 * DAY), reminder7At: null, reminder1At: null });
    clock = at(14 * DAY);
    expect(await runReserveCron(deps)).toMatchObject({ released: 0, reminded7: 0, reminded1: 0 });
    clock = at(17 * DAY);
    expect(await runReserveCron(deps)).toMatchObject({ reminded7: 1 });
    clock = at(24 * DAY);
    expect(await runReserveCron(deps)).toMatchObject({ released: 1 });
  });

  it('an owner without an address: reminder marked and audited, release done, nothing sent, no throw', async () => {
    const { name } = await claimed({ email: null });
    clock = at(7 * DAY);
    expect(await runReserveCron(deps)).toMatchObject({ reminded7: 1 });
    clock = at(14 * DAY);
    expect(await runReserveCron(deps)).toMatchObject({ released: 1 });
    expect(mailer.sent).toEqual([]);
    expect((await db.select().from(auditLog).where(eq(auditLog.podName, name))).map((a) => a.action)).toContain('release');
  });

  it("each mail goes to the pod's own owner only", async () => {
    const a = await claimed();
    const b = await claimed();
    const ea = (await db.select().from(users).where(eq(users.id, a.user.id)))[0].email;
    const eb = (await db.select().from(users).where(eq(users.id, b.user.id)))[0].email;
    const before = mailer.sent.length;
    clock = at(7 * DAY);
    await runReserveCron(deps);
    const sent = mailer.sent.slice(before);
    expect(sent.find((m) => m.subject.includes(a.name))?.to).toBe(ea);
    expect(sent.find((m) => m.subject.includes(b.name))?.to).toBe(eb);
    for (const m of sent) expect(m.text).not.toContain(m.subject.includes(a.name) ? b.name : a.name);
  });

  it('a late first run (cron down) with 2 days left says how many days are really left', async () => {
    const { name } = await claimed();
    clock = at(12 * DAY);
    const before = mailer.sent.length;
    await runReserveCron(deps);
    const [m] = mailer.sent.slice(before);
    expect(m.subject).toBe(`2 days left to point ${name}.podu.dev`);
  });
});
