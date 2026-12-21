import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { runSync } from '@/lib/cron/sync';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { updatePod, type Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { daysAgo, mkPod, mkUser, NOW, podById } from './helpers';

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

const POINT = { host: 'server' as const, target: '8.8.8.8' };
const UNTIL = new Date(NOW.getTime() + 10 * 86_400_000);
const RESERVED = { host: null, records: { _x: { TXT: ['b'] } }, status: 'reserved', reservedUntil: UNTIL, createdAt: daysAgo(4), dnsError: 'timeout' };

/** The owner's pointing lands just before the retry's provider call; that stale call removes the new A record, then fails. */
function staleApplyFails(podId: number, edit: () => Promise<unknown>) {
  const orig = dns.applyPod.bind(dns);
  let fired = false;
  vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
    if (id === podId && !fired) {
      fired = true;
      await edit();
      dns.failAfterWrites(1, true);
    }
    return orig(id, name, sets);
  });
  return () => fired;
}

// A stale retry that loses to an owner's edit and then FAILS part-way may already have removed the
// owner's new records; the repair must run for a failed stale apply too, not only a successful one.
describe('a stale retry that fails part-way after an owner edit is repaired', () => {
  it('pending', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending', dnsError: 'timeout' });
    const fired = staleApplyFails(p.id, async () => expect(await updatePod(deps, { id: u.id, login: u.login }, p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', records: { '@': { A: ['8.8.8.8'] } } });
    expect(dns.sets.filter((s) => s.podId === p.id).map((s) => `${s.type} ${s.values.join(',')}`)).toEqual(['A 8.8.8.8']);
  });

  it('reserved', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, RESERVED);
    const fired = staleApplyFails(p.id, async () => expect(await updatePod(deps, { id: u.id, login: u.login }, p.name, POINT)).toEqual({ ok: true, status: 'active' }));
    await runSync(deps, {});
    expect(fired()).toBe(true);
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', records: { '@': { A: ['8.8.8.8'] } } });
    expect(dns.sets.filter((s) => s.podId === p.id).map((s) => `${s.type} ${s.values.join(',')}`)).toEqual(['A 8.8.8.8']);
  });
});
