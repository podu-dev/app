import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { eq } from 'drizzle-orm';
import { pods } from '@/db/schema';
import { releasePod, suspendForSafeBrowsing } from '@/lib/cron/release';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { getPublicPod } from '@/lib/pods/queries';
import { toRecordSets } from '@/lib/pods/records';
import { createTestDb } from '../helpers/db';
import { auditFor, mkPod, mkUser, NOW, podById } from './helpers';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  process.env.MAIL_ADMIN_TO = 'owner-admin@example.org';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.MAIL_ADMIN_TO;
  vi.restoreAllMocks();
});

function mk() {
  const dns = new FakeDnsProvider();
  const mailer = new RecordingMailer();
  const deps: Deps = { db, dns, mailer, now: () => NOW };
  return { dns, mailer, deps };
}
async function livePod(dns: FakeDnsProvider, over: Parameters<typeof mkPod>[2] = {}) {
  const u = await mkUser(db);
  const p = await mkPod(db, u.id, { status: 'broken', brokenSince: new Date(NOW.getTime() - 20 * 86_400_000), ...over });
  await dns.applyPod(p.id, p.name, toRecordSets(p.name, p.records));
  return { u, p };
}

describe('releasePod', () => {
  it('deletes DNS and the row, audits release as system, mails the owner', async () => {
    const { dns, mailer, deps } = mk();
    const { u, p } = await livePod(dns);
    expect(await releasePod(deps, p, 'dangling')).toBe('released');
    expect(dns.sets.filter((s) => s.podId === p.id)).toEqual([]);
    expect(await podById(db, p.id)).toBeUndefined();
    const [a] = await auditFor(db, p.name);
    expect(a).toMatchObject({ actor: 'system', userId: null, action: 'release', before: { records: p.records, reason: 'dangling' }, after: null });
    expect(a.createdAt).toEqual(NOW);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe(u.email);
    expect(mailer.sent[0].subject).toBe(`${p.name}.podu.dev has been released`);
  });

  it('inactive reason is audited and mailed with that reason', async () => {
    const { dns, mailer, deps } = mk();
    const { p } = await livePod(dns);
    expect(await releasePod(deps, p, 'inactive')).toBe('released');
    expect((await auditFor(db, p.name))[0].before).toMatchObject({ reason: 'inactive' });
    expect(mailer.sent[0].text).toContain('90 days');
  });

  it('a DNS failure leaves the pod as deleting with dns_error (sync finishes it); audit and mail still happen', async () => {
    const { dns, mailer, deps } = mk();
    const { p } = await livePod(dns);
    dns.failNext(1);
    expect(await releasePod(deps, p, 'dangling')).toBe('deferred');
    const row = await podById(db, p.id);
    expect(row.status).toBe('deleting');
    expect(row.dnsError).toBe('Simulated DNS failure');
    expect(await auditFor(db, p.name)).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);
    // The records are not gone yet, so the mail must not say they are.
    expect(mailer.sent[0].text).not.toContain('we removed its records');
    expect(mailer.sent[0].text).toContain("We're removing its records now, and the name will be free in a few minutes.");
  });

  it('a completed release says the records are gone', async () => {
    const { dns, mailer, deps } = mk();
    const { p } = await livePod(dns);
    expect(await releasePod(deps, p, 'dangling')).toBe('released');
    expect(mailer.sent[0].text).toContain('so we removed its records. The name is free again.');
    expect(mailer.sent[0].text).not.toContain('removing its records now');
  });

  it('never releases a suspended or deleting pod, or one whose status changed since it was read', async () => {
    const { dns, mailer, deps } = mk();
    const { p } = await livePod(dns, { status: 'suspended' });
    expect(await releasePod(deps, p, 'dangling')).toBe('skipped');
    const { p: q } = await livePod(dns);
    // The owner edited the pod meanwhile (status pending): the stale read must not release it.
    await db.update(pods).set({ status: 'pending' }).where(eq(pods.id, q.id));
    expect(await releasePod(deps, q, 'dangling')).toBe('skipped');
    expect((await podById(db, p.id)).status).toBe('suspended');
    expect((await podById(db, q.id)).status).toBe('pending');
    expect(dns.sets.some((s) => s.podId === p.id)).toBe(true);
    expect(dns.sets.some((s) => s.podId === q.id)).toBe(true);
    expect(await auditFor(db, p.name)).toEqual([]);
    expect(mailer.sent).toEqual([]);
  });

  it('a second call on the same (already released) pod does nothing', async () => {
    const { dns, mailer, deps } = mk();
    const { p } = await livePod(dns);
    await releasePod(deps, p, 'dangling');
    expect(await releasePod(deps, p, 'dangling')).toBe('skipped');
    expect(await auditFor(db, p.name)).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);
  });

  it('no mail without an owner email', async () => {
    const { mailer, deps } = mk();
    const u = await mkUser(db, { email: null });
    const p = await mkPod(db, u.id, { status: 'broken' });
    expect(await releasePod(deps, p, 'dangling')).toBe('released');
    expect(mailer.sent).toEqual([]);
  });
});

describe('suspendForSafeBrowsing', () => {
  it('suspends, deletes DNS, audits takedown (system, safe_browsing), mails owner (reply-to abuse) and admin', async () => {
    const { dns, mailer, deps } = mk();
    const { u, p } = await livePod(dns, { status: 'active' });
    expect(await suspendForSafeBrowsing(deps, p, 'evil.example.com')).toBe(true);
    expect((await podById(db, p.id)).status).toBe('suspended');
    expect(dns.sets.filter((s) => s.podId === p.id)).toEqual([]);
    const [a] = await auditFor(db, p.name);
    expect(a).toMatchObject({ actor: 'system', userId: null, action: 'takedown', after: { reason: 'safe_browsing' } });
    expect(a.createdAt.getTime()).toBeGreaterThanOrEqual(p.createdAt.getTime());
    const owner = mailer.sent.find((m) => m.to === u.email)!;
    expect(owner.subject).toBe(`${p.name}.podu.dev has been taken down`);
    expect(owner.replyTo).toBe('abuse@podu.dev');
    const admin = mailer.sent.find((m) => m.to === 'owner-admin@example.org')!;
    expect(admin.subject).toBe(`Safe Browsing suspended ${p.name}.podu.dev`);
    expect(admin.text).toContain('evil.example.com');
    // The public lookup shows the takedown, by Podu.
    const pub = (await getPublicPod(deps, p.name))!;
    expect(pub.status).toBe('taken-down');
    expect(pub.history.at(-1)).toMatchObject({ action: 'taken-down', by: 'Podu' });
  });

  it('the takedown row is never dated before the pod was created (clock skew)', async () => {
    const { dns, deps } = mk();
    const { p } = await livePod(dns, { status: 'active', createdAt: new Date(NOW.getTime() + 60_000) });
    await suspendForSafeBrowsing(deps, p, 'evil.example.com');
    const [a] = await auditFor(db, p.name);
    expect(a.createdAt).toEqual(p.createdAt);
  });

  it('a DNS failure still suspends (the journal keeps leftovers for the sync)', async () => {
    const { dns, deps } = mk();
    const { p } = await livePod(dns, { status: 'active' });
    dns.failNext(1);
    expect(await suspendForSafeBrowsing(deps, p, 'evil.example.com')).toBe(true);
    expect((await podById(db, p.id)).status).toBe('suspended');
  });

  it('skips an already suspended or deleting pod', async () => {
    const { dns, mailer, deps } = mk();
    for (const status of ['suspended', 'deleting']) {
      const { p } = await livePod(dns, { status });
      expect(await suspendForSafeBrowsing(deps, p, 'evil.example.com')).toBe(false);
      expect((await podById(db, p.id)).status).toBe(status);
      expect(await auditFor(db, p.name)).toEqual([]);
    }
    expect(mailer.sent).toEqual([]);
  });
});
