import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { deskOutbox } from '@/db/schema';
import { dismissReport, takedown } from '@/lib/admin/moderation';
import { createAbuseReport } from '@/lib/reports/service';
import { drainOutbox } from '@/lib/desk/outbox';
import { ADMIN, makeDeps, mkLivePod, mkReport, mkUser } from '../admin/helpers';
import { DESK_SECRET, DESK_URL, FakeDesk } from './fake-desk';

let db: Db;
let desk: FakeDesk;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  desk = new FakeDesk({ status: 201 });
  deps = { ...makeDeps(db), desk: { fetchImpl: desk.fetch, timeoutMs: 50 } };
  vi.stubEnv('PODU_DESK_INTAKE_URL', DESK_URL);
  vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
  vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const outbox = (reportId: number) => db.select().from(deskOutbox).where(eq(deskOutbox.reportId, reportId)).orderBy(deskOutbox.id);
let n = 0;
const fileReport = async (podName: string) => {
  expect(await createAbuseReport(deps, { podName, reason: 'malware', details: 'Serves a malware download.' }, `mk-${++n}`)).toEqual({ ok: true });
  return (await db.select().from(deskOutbox).orderBy(deskOutbox.id)).at(-1)!.reportId;
};

describe('admin decisions → desk status calls', () => {
  it('takedown from a report: a taken_down status for every report it actions, sent right after', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const r1 = await fileReport(p.name);
    const r2 = await fileReport(p.name);
    expect(await takedown(deps, ADMIN, { reportId: r1, note: 'Malware confirmed', ban: false })).toEqual({ ok: true });
    for (const id of [r1, r2]) {
      const [, status] = await outbox(id);
      expect(status).toMatchObject({ kind: 'status', body: { decision: 'taken_down', note: 'Malware confirmed' } });
      expect(status.sentAt).not.toBeNull();
    }
    const urls = desk.calls.map((c) => c.url);
    expect(urls).toContain(`${DESK_URL}/${r1}/status`);
    expect(urls).toContain(`${DESK_URL}/${r2}/status`);
    expect(desk.calls.every((c) => c.signedOk)).toBe(true);
  });

  it('takedown by pod name also tells the desk about the open reports it actions', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const r1 = await fileReport(p.name);
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'Found by admin', ban: false })).toEqual({ ok: true });
    expect((await outbox(r1))[1]).toMatchObject({ kind: 'status', body: { decision: 'taken_down', note: 'Found by admin' } });
  });

  it('dismiss: a dismissed status, sent right after', async () => {
    const r = await fileReport('some-pod');
    expect(await dismissReport(deps, ADMIN, r, 'Not abuse')).toEqual({ ok: true });
    const [, status] = await outbox(r);
    expect(status).toMatchObject({ kind: 'status', body: { decision: 'dismissed', note: 'Not abuse' } });
    expect(status.sentAt).not.toBeNull();
    expect(desk.calls.at(-1)?.url).toBe(`${DESK_URL}/${r}/status`);
  });

  it('a report made before the outbox (no row): the decision queues report then status; desk down never fails the action', async () => {
    const rep = await mkReport(db, 'legacy-pod');
    desk.reply({ status: 503 });
    expect(await dismissReport(deps, ADMIN, rep.id, 'Old report')).toEqual({ ok: true });
    const rows = await outbox(rep.id);
    expect(rows.map((r) => [r.kind, r.sentAt])).toEqual([
      ['report', null],
      ['status', null],
    ]);
    // Only the report row was tried; the status is held behind it.
    expect(desk.calls.map((c) => c.url)).toEqual([DESK_URL]);
    desk.reply({ status: 201 });
    deps.now = () => new Date(Date.parse('2027-03-01T12:00:00Z') + 2 * 60_000);
    expect(await drainOutbox(deps)).toMatchObject({ sent: 2, pending: 0 });
  });

  it('a refused decision (409) queues nothing', async () => {
    const r = await fileReport('twice-pod');
    await dismissReport(deps, ADMIN, r, 'Not abuse');
    const before = (await outbox(r)).length;
    expect(await dismissReport(deps, ADMIN, r, 'Again')).toMatchObject({ ok: false, status: 409 });
    expect(await outbox(r)).toHaveLength(before);
  });
});
