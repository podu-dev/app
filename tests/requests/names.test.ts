import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { auditLog, nameRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import type { Deps, SessionUser } from '@/lib/pods/service';
import { createNameRequest, listMyNameRequests } from '@/lib/requests/names';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const REASON = 'My initials, for my portfolio site';
let db: Db;
let uid = 8000;
let seq = 0;
let mailer: RecordingMailer;
// Two-letter names are request-only: a letter then a digit gives 260 distinct ones.
const two = () => {
  const i = seq++;
  return `${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 10) % 26]}${i % 10}`;
};

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  mailer = new RecordingMailer();
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
});
afterEach(() => vi.unstubAllEnvs());

const deps = (over: Partial<Deps> = {}): Deps => ({ db, dns: new FakeDnsProvider(), now: () => NOW, mailer, reservedCacheMs: 0, ...over });
async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `nr${id}`, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login: `nr${id}` };
}
type Input = Parameters<typeof createNameRequest>[2];
const ask = (u: SessionUser, name: string, over: Partial<Input> = {}, d = deps()) => createNameRequest(d, u, { name, reason: REASON, ...over });
const openFor = (name: string) => db.select().from(nameRequests).where(and(eq(nameRequests.name, name), eq(nameRequests.status, 'open')));

describe('createNameRequest', () => {
  it('stores an open request with the name and reason only, writes an audit row and mails the admin', async () => {
    const u = await mkUser();
    const name = two();
    const isUnsafeTarget = vi.fn(async () => true);
    expect(await ask(u, name, {}, deps({ isUnsafeTarget }))).toEqual({ ok: true });
    const [r] = await openFor(name);
    expect(r).toMatchObject({ userId: u.id, reason: REASON, host: null, records: null, status: 'open' });
    expect(r.createdAt).toEqual(NOW);
    // No target, so nothing to check against Safe Browsing.
    expect(isUnsafeTarget).not.toHaveBeenCalled();
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'name_request')));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor: '@' + u.login, podName: name, after: null });
    expect(mailer.sent).toEqual([expect.objectContaining({ to: 'admin@podu.dev', subject: `Name request for ${name}.podu.dev` })]);
    expect(mailer.sent[0].text).toContain(REASON);
    // A request never creates a pod.
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
  });

  it('a generic word (request-only) can be asked for; the name is trimmed and lower-cased', async () => {
    const u = await mkUser();
    expect(await ask(u, '  CLOUD ')).toEqual({ ok: true });
    expect(await openFor('cloud')).toHaveLength(1);
  });

  it('a free name: 400 "That name is free. Claim it now."', async () => {
    const u = await mkUser();
    expect(await ask(u, 'hello-free-name')).toEqual({ ok: false, status: 400, error: 'That name is free. Claim it now.' });
  });

  it('a reserved or invalid name: 400 with the policy message', async () => {
    const u = await mkUser();
    expect(await ask(u, 'localhost')).toEqual({ ok: false, status: 400, error: 'Reserved. Names like admin and api are kept for the platform.' });
    expect(await ask(u, 'a')).toEqual({ ok: false, status: 400, error: 'Use 2–63 lowercase letters, numbers or hyphens, with no hyphen at the start or end.' });
  });

  it('a request-only name that is already a pod: 409 "Taken."', async () => {
    const owner = await mkUser();
    const name = two();
    await db.insert(pods).values({ name, userId: owner.id, host: 'vercel', records: { '@': { CNAME: 'x.vercel-dns.com' } }, status: 'active' });
    expect(await ask(await mkUser(), name)).toEqual({ ok: false, status: 409, error: 'Taken.' });
  });

  it('banned or a young GitHub account: 403 like a claim', async () => {
    expect(await ask(await mkUser({ bannedAt: NOW }), two())).toEqual({ ok: false, status: 403, error: "Your account can't claim pods." });
    const young = await mkUser({ ghCreatedAt: new Date(NOW.getTime() - 10 * DAY) });
    expect(await ask(young, two())).toEqual({ ok: false, status: 403, error: 'Your GitHub or GitLab account needs to be 30 days old. You can claim from 2026-12-08.' });
  });

  it('at the pod limit: 403 with the claim message; a personal limit counts', async () => {
    const u = await mkUser({ podLimit: 1, podLimitReason: 'test' });
    await db.insert(pods).values({ name: `lim${u.id}`, userId: u.id, host: 'vercel', records: { '@': { CNAME: 'x.vercel-dns.com' } }, status: 'active' });
    expect(await ask(u, two())).toEqual({ ok: false, status: 403, error: "You've used your 1 pod. Delete it to claim another." });
  });

  it.each([
    ['short', 'too short'],
    ['long', 'x'.repeat(501)],
  ])('reason too %s: 400', async (_k, reason) => {
    expect(await ask(await mkUser(), two(), { reason })).toEqual({ ok: false, status: 400, error: 'Tell us why in 10 to 500 characters.' });
  });

  it('one open request per name: 409 for the next person', async () => {
    const name = two();
    expect(await ask(await mkUser(), name)).toEqual({ ok: true });
    expect(await ask(await mkUser(), name)).toEqual({ ok: false, status: 409, error: 'Someone has already asked for this name.' });
    expect(await openFor(name)).toHaveLength(1);
  });

  it('the same user asking again for a name: 409 "already asked"', async () => {
    const u = await mkUser();
    const name = two();
    expect(await ask(u, name)).toEqual({ ok: true });
    expect(await ask(u, name)).toEqual({ ok: false, status: 409, error: "You've already asked for this name." });
  });

  it('another user asking for an open name and a 4th open request are refused', async () => {
    const name = two();
    expect(await ask(await mkUser(), name)).toEqual({ ok: true });
    expect(await ask(await mkUser(), name)).toEqual({ ok: false, status: 409, error: 'Someone has already asked for this name.' });
    const u = await mkUser();
    for (let i = 0; i < 3; i++) expect(await ask(u, two())).toEqual({ ok: true });
    expect(await ask(u, two())).toEqual({ ok: false, status: 409, error: 'You have 3 open requests. Wait for a decision first.' });
  });

  it('a decided request frees the name for a new one', async () => {
    const name = two();
    expect(await ask(await mkUser(), name)).toEqual({ ok: true });
    await db.update(nameRequests).set({ status: 'rejected', decidedAt: NOW }).where(eq(nameRequests.name, name));
    expect(await ask(await mkUser(), name)).toEqual({ ok: true });
  });

  it('at most 3 open requests per user: the 4th is 409', async () => {
    const u = await mkUser();
    for (let i = 0; i < 3; i++) expect(await ask(u, two())).toEqual({ ok: true });
    const fourth = two();
    expect(await ask(u, fourth)).toEqual({ ok: false, status: 409, error: 'You have 3 open requests. Wait for a decision first.' });
    expect(await openFor(fourth)).toHaveLength(0);
  });

  it('parallel requests by one user with 2 open: only one more gets through', async () => {
    const u = await mkUser();
    for (let i = 0; i < 2; i++) expect(await ask(u, two())).toEqual({ ok: true });
    const rs = await Promise.all([ask(u, two()), ask(u, two()), ask(u, two())]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const open = await db.select().from(nameRequests).where(and(eq(nameRequests.userId, u.id), eq(nameRequests.status, 'open')));
    expect(open).toHaveLength(3);
  });

  it('a mail failure never fails the request', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await ask(await mkUser(), two(), {}, deps({ mailer: { send: async () => { throw new Error('x'); } } }));
    err.mockRestore();
    expect(r).toEqual({ ok: true });
  });
});

describe('listMyNameRequests', () => {
  it('open and decided in the last 30 days, mine only, newest first', async () => {
    const u = await mkUser();
    const [a, b, c] = [two(), two(), two()];
    const rec = { '@': { CNAME: 'x.vercel-dns.com' } };
    await db.insert(nameRequests).values([
      { name: a, userId: u.id, reason: REASON, host: 'vercel', records: rec, createdAt: new Date(NOW.getTime() - DAY) },
      { name: b, userId: u.id, reason: REASON, host: 'vercel', records: rec, status: 'approved', decidedBy: '@admin', decisionNote: 'Enjoy.', createdAt: new Date(NOW.getTime() - 9 * DAY), decidedAt: new Date(NOW.getTime() - 8 * DAY) },
      { name: c, userId: u.id, reason: REASON, host: 'vercel', records: rec, status: 'rejected', createdAt: new Date(NOW.getTime() - 60 * DAY), decidedAt: new Date(NOW.getTime() - 40 * DAY) },
    ]);
    await ask(await mkUser(), two());
    expect(await listMyNameRequests(deps(), u)).toEqual([
      { name: a, status: 'open', decisionNote: null, createdAt: new Date(NOW.getTime() - DAY).toISOString(), decidedAt: null },
      { name: b, status: 'approved', decisionNote: 'Enjoy.', createdAt: new Date(NOW.getTime() - 9 * DAY).toISOString(), decidedAt: new Date(NOW.getTime() - 8 * DAY).toISOString() },
    ]);
  });
});
