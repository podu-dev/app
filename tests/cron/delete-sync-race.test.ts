import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog } from '@/db/schema';
import { runSync } from '@/lib/cron/sync';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { deletePod, type Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { mkPod, mkUser, NOW, podById } from './helpers';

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

// The owner's delete now marks the pod `deleting` before its DNS call, so a sync run in that window may finish the
// delete first. The owner's delete still succeeded: it must not report 404 or audit a false 'delete_failed'.
describe('owner delete racing the sync finishDeleting', () => {
  it('a sync that finishes the delete during the owner call still reports deleted, no delete_failed audit', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await dns.applyPod(p.id, p.name, [{ relativeName: p.name, type: 'CNAME', values: ['cname.vercel-dns.com'] }]);
    const orig = dns.deletePod.bind(dns);
    let fired = false;
    vi.spyOn(dns, 'deletePod').mockImplementation(async (id) => {
      if (!fired) {
        fired = true;
        const s = await runSync(deps, {});
        expect(s.deleting).toMatchObject({ done: 1 });
      }
      return orig(id);
    });
    const r = await deletePod(deps, { id: u.id, login: u.login }, p.name);
    expect(fired).toBe(true);
    expect(await podById(db, p.id)).toBeUndefined();
    expect(dns.sets.filter((s) => s.podId === p.id)).toEqual([]);
    expect(r).toEqual({ ok: true, status: 'deleted' });
    const failed = await db.select().from(auditLog).where(and(eq(auditLog.podName, p.name), eq(auditLog.action, 'delete_failed')));
    expect(failed).toEqual([]);
  });
});
