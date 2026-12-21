import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, pods } from '@/db/schema';
import { runReserveCron } from '@/lib/cron/reserve';
import { banUser, takedown } from '@/lib/admin/moderation';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer, type MailMessage } from '@/lib/mail/types';
import { claimPod, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { DAY, mkPod, mkUser, nm, NOW } from './helpers';

const HOUR = 3_600_000;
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

async function claimed(): Promise<{ user: SessionUser; email: string; name: string }> {
  const u = await mkUser(db);
  const user = { id: u.id, login: u.login };
  const name = nm('rsv');
  const r = await claimPod(deps, user, { name });
  expect(r).toMatchObject({ ok: true, status: 'reserved' });
  return { user, email: u.email!, name };
}
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];
const auditRows = (name: string, action: string) => db.select().from(auditLog).where(eq(auditLog.podName, name)).then((r) => r.filter((a) => a.action === action));
/** Runs the cron at `ms` after day 0 and returns the summary and the mails it sent. */
async function runAt(ms: number) {
  clock = at(ms);
  const before = mailer.sent.length;
  const summary = await runReserveCron(deps);
  return { summary, mails: mailer.sent.slice(before) as MailMessage[] };
}
const NONE = { released: 0, deferred: 0, reminded7: 0, reminded1: 0, skipped: 0 };

describe('runReserveCron: the 14-day pointing clock', () => {
  it('day 0 claim → reminders at 7 and 1 days left → released at 14 days, each once', async () => {
    const { user, email, name } = await claimed();
    // The claim mail itself.
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: email, subject: `${name}.podu.dev is yours` });
    const id = (await row(name)).id;
    await updatePod(deps, user, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:abc' }] });
    expect(dns.sets.filter((s) => s.podId === id)).toHaveLength(1);

    // 7 days and 1 hour left: nothing yet.
    expect(await runAt(6 * DAY + 23 * HOUR)).toEqual({ summary: { ok: true, ...NONE }, mails: [] });

    // Exactly 7 days left (reserved_until - now = 7 days): the 7-day reminder.
    const r7 = await runAt(7 * DAY);
    expect(r7.summary).toEqual({ ok: true, ...NONE, reminded7: 1 });
    expect(r7.mails).toHaveLength(1);
    expect(r7.mails[0]).toMatchObject({ to: email, subject: `7 days left to point ${name}.podu.dev` });
    expect(r7.mails[0].text).toContain('15 March 2027');
    expect(await row(name)).toMatchObject({ status: 'reserved', reminder7At: at(7 * DAY), reminder1At: null });
    const [a7] = await auditRows(name, 'reserve_reminder');
    expect(a7).toMatchObject({ actor: 'system', userId: null, before: null, after: { daysLeft: 7 } });

    // Rerun the same day: nothing new.
    expect(await runAt(7 * DAY)).toEqual({ summary: { ok: true, ...NONE }, mails: [] });

    // 1 day left: the 1-day reminder only.
    const r1 = await runAt(13 * DAY);
    expect(r1.summary).toEqual({ ok: true, ...NONE, reminded1: 1 });
    expect(r1.mails).toHaveLength(1);
    expect(r1.mails[0].subject).toBe(`1 day left to point ${name}.podu.dev`);
    expect(await row(name)).toMatchObject({ reminder7At: at(7 * DAY), reminder1At: at(13 * DAY) });

    // Half a day left: nothing.
    expect(await runAt(13 * DAY + 12 * HOUR)).toEqual({ summary: { ok: true, ...NONE }, mails: [] });

    // The clock ran out: released, mailed, audited, TXT gone from DNS, name free for anyone.
    const rel = await runAt(14 * DAY);
    expect(rel.summary).toEqual({ ok: true, ...NONE, released: 1 });
    expect(rel.mails).toHaveLength(1);
    expect(rel.mails[0]).toMatchObject({ to: email, subject: `${name}.podu.dev has been released` });
    expect(rel.mails[0].text).toContain("wasn't pointed within 14 days");
    expect(await row(name)).toBeUndefined();
    expect(dns.sets.filter((s) => s.podId === id)).toEqual([]);
    const [ra] = await auditRows(name, 'release');
    expect(ra).toMatchObject({ actor: 'system', userId: null, after: null, before: { reason: 'unpointed', records: { _atproto: { TXT: ['did=did:plc:abc'] } } } });
    expect(ra.createdAt).toEqual(at(14 * DAY));
    expect(await auditRows(name, 'reserve_reminder')).toHaveLength(2);

    const other = await mkUser(db);
    expect(await claimPod(deps, { id: other.id, login: other.login }, { name })).toMatchObject({ ok: true, status: 'reserved' });
    expect((await row(name)).userId).toBe(other.id);
    await db.delete(pods).where(eq(pods.name, name));

    // A day later: nothing left to do.
    expect(await runAt(15 * DAY)).toEqual({ summary: { ok: true, ...NONE }, mails: [] });
  });

  it('a first run with 1 day left sends only the 1-day reminder (and marks the 7-day one done)', async () => {
    const { name } = await claimed();
    const r = await runAt(13 * DAY);
    expect(r.summary).toEqual({ ok: true, ...NONE, reminded1: 1 });
    expect(r.mails.map((m) => m.subject)).toEqual([`1 day left to point ${name}.podu.dev`]);
    expect(await row(name)).toMatchObject({ reminder7At: at(13 * DAY), reminder1At: at(13 * DAY) });
    expect((await auditRows(name, 'reserve_reminder')).map((a) => a.after)).toEqual([{ daysLeft: 1 }]);
    expect(await runAt(13 * DAY + HOUR)).toEqual({ summary: { ok: true, ...NONE }, mails: [] });
  });

  it('a first run after the clock ran out releases without any reminder', async () => {
    const { name } = await claimed();
    const r = await runAt(20 * DAY);
    expect(r.summary).toEqual({ ok: true, ...NONE, released: 1 });
    expect(r.mails.map((m) => m.subject)).toEqual([`${name}.podu.dev has been released`]);
  });

  it('a pod pointed at day 5 gets no reminders and is never released', async () => {
    const { user, name } = await claimed();
    clock = at(5 * DAY);
    expect(await updatePod(deps, user, name, { host: 'vercel', target: 'cname.vercel-dns.com' })).toEqual({ ok: true, status: 'active' });
    const before = mailer.sent.length;
    for (const d of [7, 13, 14, 15, 30]) expect((await runAt(d * DAY)).summary).toEqual({ ok: true, ...NONE });
    expect(mailer.sent.length).toBe(before);
    expect(await row(name)).toMatchObject({ status: 'active', reservedUntil: null });
  });

  it('a pod taken down while reserved is never reminded or released by this cron', async () => {
    const { name } = await claimed();
    clock = at(DAY);
    expect(await takedown(deps, ADMIN, { podName: name, note: 'Phishing name', ban: false })).toEqual({ ok: true });
    const before = mailer.sent.length;
    for (const d of [7, 13, 14, 20]) expect((await runAt(d * DAY)).summary).toEqual({ ok: true, ...NONE });
    expect(mailer.sent.length).toBe(before);
    expect(await row(name)).toMatchObject({ status: 'suspended' });
  });

  it("a banned owner's reserved pod is suspended by the ban, so it is skipped", async () => {
    const { user, name } = await claimed();
    clock = at(DAY);
    expect(await banUser(deps, ADMIN, user.id, 'Spam across accounts')).toEqual({ ok: true });
    for (const d of [7, 13, 14]) expect((await runAt(d * DAY)).summary).toEqual({ ok: true, ...NONE });
    expect(await row(name)).toMatchObject({ status: 'suspended' });
  });

  it('two concurrent runs send each mail once', async () => {
    const a = await claimed();
    const b = await claimed();
    // a: 7 days left; b: clock ran out.
    clock = at(7 * DAY);
    await db.update(pods).set({ reservedUntil: at(7 * DAY) }).where(eq(pods.name, b.name));
    const before = mailer.sent.length;
    const [s1, s2] = await Promise.all([runReserveCron(deps), runReserveCron(deps)]);
    const sent = mailer.sent.slice(before).map((m) => m.subject).sort();
    expect(sent).toEqual([`${b.name}.podu.dev has been released`, `7 days left to point ${a.name}.podu.dev`].sort());
    expect(s1.reminded7 + s2.reminded7).toBe(1);
    expect(s1.released + s2.released).toBe(1);
    expect(await auditRows(a.name, 'reserve_reminder')).toHaveLength(1);
    expect(await auditRows(b.name, 'release')).toHaveLength(1);
  });

  it('a failing mailer neither breaks the run nor clears the marker (at most one mail)', async () => {
    const { name } = await claimed();
    const send = vi.fn(async () => {
      throw new Error('graph down');
    });
    deps = { ...deps, mailer: { send } };
    clock = at(7 * DAY);
    expect(await runReserveCron(deps)).toEqual({ ok: true, ...NONE, reminded7: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await row(name)).reminder7At).toEqual(at(7 * DAY));
    expect(await runReserveCron(deps)).toEqual({ ok: true, ...NONE });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a DNS failure on release leaves the row as deleting for the sync (deferred) and says so in the mail', async () => {
    const { user, name } = await claimed();
    await updatePod(deps, user, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] });
    dns.failNext(1);
    const r = await runAt(14 * DAY);
    expect(r.summary).toEqual({ ok: true, ...NONE, deferred: 1 });
    expect(await row(name)).toMatchObject({ status: 'deleting', dnsError: 'Simulated DNS failure' });
    expect(r.mails[0].text).toContain("We're removing its records now");
  });

  it('a reserved pod with nothing in DNS is released without a provider call', async () => {
    const { name } = await claimed();
    expect((await runAt(14 * DAY)).summary).toMatchObject({ released: 1 });
    expect(await row(name)).toBeUndefined();
    expect(dns.calls).toEqual([]);
  });

  it('a pod whose clock was moved forward meanwhile is not released on the stale read', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { host: null, records: {}, status: 'reserved', reservedUntil: at(-DAY), createdAt: at(-15 * DAY) });
    // Simulate a restore that gave a fresh clock between the read and the release: the guard re-checks reserved_until.
    const { releasePod } = await import('@/lib/cron/release');
    await db.update(pods).set({ reservedUntil: at(10 * DAY) }).where(eq(pods.id, p.id));
    expect(await releasePod(deps, p, 'unpointed')).toBe('skipped');
    expect(await row(p.name)).toMatchObject({ status: 'reserved' });
  });

  it('stops starting work when the time budget is spent', async () => {
    await claimed();
    await claimed();
    clock = at(14 * DAY);
    let calls = 0;
    const s = await runReserveCron(deps, { budgetMs: 1, elapsedMs: () => (calls++ === 0 ? 0 : 5) });
    expect(s.released).toBe(1);
    expect((await db.select().from(pods)).filter((p) => p.status === 'reserved')).toHaveLength(1);
  });
});
