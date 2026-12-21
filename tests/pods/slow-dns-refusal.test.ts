/**
 * A DNS refusal that comes back after a later write to the same pod has landed (an automatic update or an owner edit)
 * never undoes that write: its records, its change time and its DNS stay.
 */
import { beforeAll, expect, it, vi } from 'vitest';
vi.mock('@/lib/deps', () => ({ getDeps: () => null }));
vi.mock('@/auth', () => ({ auth: async () => null }));
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DnsError } from '@/lib/dns/types';
import { auditLog, podDdnsTokens, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { createDdnsToken, ddnsUpdate } from '@/lib/pods/ddns';
import { claimPod, EDIT_SUPERSEDED, updatePod, type Deps } from '@/lib/pods/service';

const MIN = 60_000;
let db: Db;
let now = new Date('2027-04-01T12:00:00Z');
beforeAll(async () => {
  db = await createTestDb();
});

it('a slow DNS refusal after a later update landed leaves that update and its change time alone', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = { id: 99_001, login: 'slowref' };
  await db.insert(users).values({ id: user.id, login: user.login, ghCreatedAt: new Date(now.getTime() - 400 * 86_400_000) });
  expect(await claimPod(deps, user, { name: 'slowref' })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, 'slowref', { host: 'server', target: '8.8.4.60' })).toMatchObject({ ok: true });
  const t = await createDdnsToken(deps, user, 'slowref');
  if (!t.ok) throw new Error(t.error);
  now = new Date(now.getTime() + 10 * MIN);

  const orig = dns.applyPod.bind(dns);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  dns.applyPod = (async (...args: Parameters<typeof orig>) => {
    if (++calls === 1) {
      await gate;
      throw new DnsError('refused', false);
    }
    return orig(...args);
  }) as typeof dns.applyPod;

  const first = ddnsUpdate(deps, { token: t.token, sent: '8.8.4.61', caller: null });
  while (calls === 0) await new Promise((r) => setTimeout(r, 5));
  now = new Date(now.getTime() + 6 * MIN);
  const laterAt = now;
  expect(await ddnsUpdate(deps, { token: t.token, sent: '8.8.4.62', caller: null })).toMatchObject({ code: 'good', ip: '8.8.4.62' });
  release();
  await first;

  const [p] = await db.select().from(pods).where(eq(pods.name, 'slowref'));
  const [tok] = await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, p.id));
  expect(tok.lastIpChangeAt?.getTime()).toBe(laterAt.getTime());
  expect(await first).toMatchObject({ code: 'dnserr' });
  expect({ A: p.records['@'].A, dnsError: p.dnsError, status: p.status }).toEqual({ A: ['8.8.4.62'], dnsError: null, status: 'active' });
});

it('an owner edit refused late by DNS never undoes an owner edit that landed meanwhile', async () => {
  const dns = new FakeDnsProvider();
  const deps = { db, dns, now: () => now } as Deps;
  const user = { id: 99_002, login: 'slowown' };
  await db.insert(users).values({ id: user.id, login: user.login, ghCreatedAt: new Date(now.getTime() - 400 * 86_400_000) });
  expect(await claimPod(deps, user, { name: 'slowown' })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, 'slowown', { host: 'server', target: '8.8.4.70' })).toMatchObject({ ok: true });
  now = new Date(now.getTime() + 10 * MIN);

  const orig = dns.applyPod.bind(dns);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  dns.applyPod = (async (...args: Parameters<typeof orig>) => {
    if (++calls === 1) {
      await gate;
      throw new DnsError('refused', false);
    }
    return orig(...args);
  }) as typeof dns.applyPod;

  const a = updatePod(deps, user, 'slowown', { host: 'server', target: '8.8.4.71' });
  while (calls === 0) await new Promise((r) => setTimeout(r, 5));
  now = new Date(now.getTime() + MIN);
  expect(await updatePod(deps, user, 'slowown', { host: 'server', target: '8.8.4.72' })).toMatchObject({ ok: true });
  release();
  expect(await a).toMatchObject({ ok: false, status: 409, error: EDIT_SUPERSEDED });

  const [p] = await db.select().from(pods).where(eq(pods.name, 'slowown'));
  expect({ A: p.records['@'].A, dnsError: p.dnsError, status: p.status }).toEqual({ A: ['8.8.4.72'], dnsError: null, status: 'active' });
  // DNS still holds the later edit: nothing was removed.
  expect(dns.sets.find((x) => x.relativeName === 'slowown' && x.type === 'A')?.values).toEqual(['8.8.4.72']);
  const trail = await db.select().from(auditLog).where(eq(auditLog.podName, 'slowown'));
  expect(trail.map((r) => r.action)).toContain('update_failed');
});
