import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db';
import { auditLog, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { ACTIVITY_LIMIT, describeActivity, listPodActivity, type ActivityRow } from '@/lib/pods/activity';

const OWNER = 501;
const AT = new Date('2026-11-20T10:00:00.000Z');
const row = (over: Partial<ActivityRow>): ActivityRow => ({ id: 1, userId: OWNER, actor: '@alice', action: 'claim', before: null, after: null, createdAt: AT, ...over });
const said = (over: Partial<ActivityRow>) => describeActivity(row(over), OWNER);

describe('describeActivity: plain words', () => {
  it('claim, with the pointing deadline', () => {
    expect(said({ after: { status: 'reserved', reservedUntil: '2026-12-04T10:00:00.000Z' } })).toEqual({
      id: 1,
      at: AT.toISOString(),
      actor: 'You',
      text: 'Claimed it. Point it by 4 Dec 2026.',
    });
    expect(said({ after: null })?.text).toBe('Claimed it.');
  });

  it('first pointing, a new target, a records-only edit and a reserved TXT edit', () => {
    expect(said({ action: 'update', before: { host: null, records: {} }, after: { host: 'vercel', records: { '@': { CNAME: 'alice.vercel.app' } } } })?.text).toBe(
      'Pointed it at alice.vercel.app.',
    );
    expect(
      said({ action: 'update', before: { host: 'vercel', records: { '@': { CNAME: 'a.vercel.app' } } }, after: { host: 'server', records: { '@': { A: ['203.0.113.10', '203.0.113.11'] } } } })?.text,
    ).toBe('Changed where it points: 203.0.113.10, 203.0.113.11.');
    expect(
      said({ action: 'update', before: { host: 'vercel', records: { '@': { CNAME: 'a.vercel.app' } } }, after: { host: 'vercel', records: { '@': { CNAME: 'a.vercel.app' }, _discord: { TXT: ['dh=1'] } } } })?.text,
    ).toBe('Updated its records.');
    expect(said({ action: 'update', before: { records: {} }, after: { records: { _discord: { TXT: ['dh=1'] } } } })?.text).toBe('Updated its TXT records.');
    expect(said({ action: 'update_failed', after: { error: 'permanent: secret provider text' } })?.text).toBe('A change was refused by DNS. The earlier records were kept.');
  });

  it('reminders, releases and takedowns by Podu, with their reasons; never the raw note', () => {
    const sys = { userId: null, actor: 'system' };
    expect(said({ ...sys, action: 'reserve_reminder', after: { daysLeft: 7 } })).toMatchObject({ actor: 'Podu', text: 'Reminder emailed: 7 days left to point it.' });
    expect(said({ ...sys, action: 'reserve_reminder', after: { daysLeft: 1 } })?.text).toBe('Reminder emailed: 1 day left to point it.');
    expect(said({ ...sys, action: 'release', before: { reason: 'unpointed' } })?.text).toBe('Released: it was not pointed within 14 days.');
    expect(said({ ...sys, action: 'release', before: { reason: 'dangling' } })?.text).toBe('Released: its address stopped resolving for 14 days.');
    expect(said({ ...sys, action: 'takedown', after: { reason: 'safe_browsing' } })).toMatchObject({ actor: 'Podu', text: 'Taken down: Google Safe Browsing flagged it.' });
    const admin = { userId: 900, actor: '@the-admin' };
    expect(said({ ...admin, action: 'takedown', after: { reason: 'report', note: 'private note', report: 4 } })).toMatchObject({
      actor: 'Podu admin',
      text: 'Taken down after an abuse report.',
    });
    expect(JSON.stringify(said({ ...admin, action: 'takedown', after: { reason: 'report', note: 'private note' } }))).not.toContain('private');
    expect(said({ ...admin, action: 'restore' })).toMatchObject({ actor: 'Podu admin', text: 'Restored.' });
    expect(said({ ...admin, action: 'release', before: { reason: 'admin' } })).toMatchObject({ actor: 'Podu admin', text: 'Released by Podu.' });
  });

  it('requests and their decisions', () => {
    expect(said({ action: 'mx_request' })).toMatchObject({ actor: 'You', text: 'Asked for email (MX) records.' });
    expect(said({ action: 'ns_request' })?.text).toBe('Asked for its own nameservers.');
    expect(said({ userId: 900, actor: '@adm', action: 'mx_approve' })).toMatchObject({ actor: 'Podu admin', text: 'Email (MX) request approved.' });
    expect(said({ userId: 900, actor: '@adm', action: 'ns_reject', after: { note: 'no' } })).toMatchObject({ actor: 'Podu admin', text: 'Nameserver request declined.' });
  });

  it('shared verification values', () => {
    expect(said({ action: 'shared_txt_add', after: { label: '_vercel', value: 'vc-domain-verify=alice.podu.dev,1' } })?.text).toBe(
      'Added a verification value on _vercel.podu.dev.',
    );
    expect(said({ userId: null, actor: 'system', action: 'shared_txt_expire', before: { label: '_vercel', expired: true } })?.text).toBe(
      'A verification value on _vercel.podu.dev expired and was removed.',
    );
  });
});

describe('describeActivity: actors are masked', () => {
  it('the owner is "You", system rows "Podu", admin actions "Podu admin"; the admin login never shows', () => {
    expect(said({ action: 'claim' })?.actor).toBe('You');
    expect(said({ userId: null, actor: 'system', action: 'reserve_reminder', after: { daysLeft: 7 } })?.actor).toBe('Podu');
    const r = said({ userId: 900, actor: '@secret-admin', action: 'resync', after: { ok: true } });
    expect(r?.actor).toBe('Podu admin');
    expect(JSON.stringify(r)).not.toContain('secret-admin');
  });

  it("another user's own-action rows are dropped, and so are unknown actions", () => {
    expect(said({ userId: 777, actor: '@someone-else', action: 'update', after: { records: {} } })).toBeNull();
    expect(said({ userId: 777, actor: '@someone-else', action: 'mx_request' })).toBeNull();
    expect(said({ action: 'report_dismiss' })).toBeNull();
    expect(said({ action: 'reserved_add' })).toBeNull();
  });
});

describe('listPodActivity', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
    await db.insert(users).values([
      { id: OWNER, login: 'alice', ghCreatedAt: new Date('2020-01-01') },
      { id: 777, login: 'bob', ghCreatedAt: new Date('2020-01-01') },
    ]);
  });

  it("this pod's lifetime only, newest first, capped at ACTIVITY_LIMIT", async () => {
    const created = new Date('2026-11-10T00:00:00.000Z');
    await db.insert(pods).values({ name: 'alice', userId: OWNER, host: null, status: 'reserved', records: {}, reservedUntil: new Date('2026-11-24T00:00:00Z'), createdAt: created });
    const t = (min: number) => new Date(created.getTime() + min * 60_000);
    await db.insert(auditLog).values([
      // An earlier owner's lifetime of the same name: never shown.
      { userId: 777, actor: '@bob', action: 'claim', podName: 'alice', createdAt: new Date('2026-10-01T00:00:00Z') },
      { userId: OWNER, actor: '@alice', action: 'claim', podName: 'alice', after: { reservedUntil: '2026-11-24T00:00:00.000Z' }, createdAt: created },
      { userId: OWNER, actor: '@alice', action: 'claim', podName: 'other', createdAt: t(1) },
      { userId: null, actor: 'system', action: 'reserve_reminder', podName: 'alice', after: { daysLeft: 7 }, createdAt: t(2) },
      { userId: 900, actor: '@adm', action: 'report_dismiss', podName: 'alice', after: { note: 'x' }, createdAt: t(3) },
    ]);
    const items = await listPodActivity({ db }, { name: 'alice', userId: OWNER, createdAt: created });
    expect(items.map((i) => i.text)).toEqual(['Reminder emailed: 7 days left to point it.', 'Claimed it. Point it by 24 Nov 2026.']);

    await db.insert(auditLog).values(
      Array.from({ length: ACTIVITY_LIMIT + 5 }, (_, i) => ({ userId: OWNER, actor: '@alice', action: 'update', podName: 'alice', before: { records: {} }, after: { records: {} }, createdAt: t(10 + i) })),
    );
    const many = await listPodActivity({ db }, { name: 'alice', userId: OWNER, createdAt: created });
    expect(many).toHaveLength(ACTIVITY_LIMIT);
    expect(new Date(many[0].at).getTime()).toBe(t(10 + ACTIVITY_LIMIT + 4).getTime());
  });
});
