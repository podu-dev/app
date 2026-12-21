import { describe, it, expect, beforeAll } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { auditLog, pods, users } from '@/db/schema';
import { getPublicPod, listMyPods } from '@/lib/pods/queries';
import type { Db } from '@/db/client';
import type { Deps } from '@/lib/pods/service';

let db: Db;
let deps: Deps;
const recs = { '@': { CNAME: 'cname.vercel-dns.com' } };
const t = (d: number) => new Date(Date.UTC(2026, 10, d));

beforeAll(async () => {
  db = await createTestDb();
  deps = { db, dns: new FakeDnsProvider() };
  await db.insert(users).values([
    { id: 1, login: 'alice', ghCreatedAt: t(1) },
    { id: 2, login: 'bob', ghCreatedAt: t(1) },
    { id: 3, login: 'carol', ghCreatedAt: t(1) },
  ]);
});

const mk = (name: string, userId: number, status: string, day: number, extra: Record<string, unknown> = {}) =>
  db.insert(pods).values({ name, userId, host: 'vercel', records: recs, status, createdAt: t(day), ...extra });

describe('listMyPods', () => {
  it('returns only this user pods, oldest first', async () => {
    await mk('lm-b', 1, 'active', 5);
    await mk('lm-a', 1, 'active', 3);
    await mk('lm-other', 2, 'active', 4);
    const r = await listMyPods(deps, { id: 1, login: 'alice' });
    expect(r.map((p) => p.name)).toEqual(['lm-a', 'lm-b']);
    expect(r[0]).toMatchObject({ host: 'vercel', status: 'active', records: recs, createdAt: t(3).toISOString(), brokenSince: null, dnsError: null });
  });
  it('maps dnsError to a safe sentence only when broken', async () => {
    await mk('lm-broken', 2, 'broken', 6, { dnsError: 'ARM 403 secret thing', brokenSince: t(7) });
    await mk('lm-pending', 2, 'pending', 7, { dnsError: 'ARM 500 raw' });
    const r = await listMyPods(deps, { id: 2, login: 'bob' });
    const broken = r.find((p) => p.name === 'lm-broken')!;
    expect(broken.dnsError).toBe("Your host isn't answering yet.");
    expect(broken.brokenSince).toBe(t(7).toISOString());
    expect(r.find((p) => p.name === 'lm-pending')!.dnsError).toBeNull();
    expect(JSON.stringify(r)).not.toContain('ARM');
  });
  it('lastCheck: when the last scan ran and whether it reached the site and resolved, never the raw scan JSON; null without a scan', async () => {
    await mk('lm-scan', 3, 'active', 8, { lastScan: { at: '2026-11-20T08:00:00.000Z', safe_browsing: false, resolves: true, reaches: false } });
    await mk('lm-scan-old', 3, 'active', 9, { lastScan: { at: '2026-11-20T09:00:00.000Z', safe_browsing: false, resolves: true } });
    await mk('lm-noscan', 3, 'active', 10);
    await mk('lm-badscan', 3, 'active', 11, { lastScan: { at: 'nope', safe_browsing: false, resolves: true } });
    const r = await listMyPods(deps, { id: 3, login: 'carol' });
    const by = (n: string) => r.find((p) => p.name === n)!;
    expect(by('lm-scan').lastCheck).toEqual({ at: '2026-11-20T08:00:00.000Z', reaches: false, resolves: true, flagged: false });
    expect(by('lm-scan-old').lastCheck).toEqual({ at: '2026-11-20T09:00:00.000Z', reaches: null, resolves: true, flagged: false });
    expect(by('lm-noscan').lastCheck).toBeNull();
    expect(by('lm-badscan').lastCheck).toBeNull();
    expect(JSON.stringify(r)).not.toContain('safe_browsing');
  });
});

describe('getPublicPod', () => {
  it('returns null for a missing pod and for a deleting pod', async () => {
    expect(await getPublicPod(deps, 'nope-nope')).toBeNull();
    await mk('gp-del', 1, 'deleting', 8);
    expect(await getPublicPod(deps, 'gp-del')).toBeNull();
  });
  it('maps statuses', async () => {
    const cases: [string, string][] = [['active', 'live'], ['pending', 'setting-up'], ['broken', 'not-reaching'], ['suspended', 'taken-down']];
    for (const [s, want] of cases) {
      await mk(`gp-${s}`, 1, s, 9);
      expect((await getPublicPod(deps, `gp-${s}`))!.status).toBe(want);
    }
  });
  it('hides records for a taken-down pod but keeps them for others', async () => {
    expect((await getPublicPod(deps, 'gp-suspended'))!.records).toEqual({});
    expect((await getPublicPod(deps, 'gp-active'))!.records).toEqual(recs);
  });
  it('shows a custom TXT record under its typed name like any other TXT record', async () => {
    const records = { '@': { A: ['203.0.113.7'], TXT: ['my-service=1'] }, _myservice: { TXT: ['token=1'] } };
    await mk('gp-custom', 1, 'active', 9, { host: 'server', records });
    expect((await getPublicPod(deps, 'gp-custom'))!.records).toEqual(records);
  });
  it('excludes *_failed and other audit rows and never returns before/after', async () => {
    await mk('gp-hist', 1, 'active', 10);
    const row = (action: string, day: number, actor = '@alice') =>
      ({ userId: 1, actor, action, podName: 'gp-hist', before: { secret: 'B' }, after: { secret: 'A' }, createdAt: t(day) });
    await db.insert(auditLog).values([
      row('claim', 10), row('update', 11), row('update_failed', 12), row('claim_failed', 12), row('delete', 13), row('scan', 14, 'system'), row('takedown', 15, '@admin'),
    ]);
    const p = (await getPublicPod(deps, 'gp-hist'))!;
    expect(p.owner).toBe('al****e');
    expect(p.claimedAt).toBe(t(10).toISOString());
    expect(p.history.map((h) => h.action)).toEqual(['claimed', 'changed', 'taken-down']);
    expect(p.history[2].by).toBe('Podu');
    expect(JSON.stringify(p)).not.toContain('@admin');
    expect(p.history[0]).toEqual({ action: 'claimed', at: t(10).toISOString(), by: '@al****e' });
    expect(JSON.stringify(p)).not.toContain('alice');
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(Object.keys(p).sort()).toEqual(['claimedAt', 'history', 'lastScan', 'name', 'owner', 'ownerProvider', 'records', 'status', 'verification']);
  });
  it('does not leak a previous owner of a re-claimed name', async () => {
    const row = (action: string, day: number, userId: number, actor: string) =>
      ({ userId, actor, action, podName: 'gp-reuse', before: null, after: null, createdAt: t(day) });
    await db.insert(auditLog).values([row('claim', 11, 1, '@alice'), row('update', 12, 1, '@alice'), row('delete', 13, 1, '@alice'), row('takedown', 12, 9, '@admin')]);
    await mk('gp-reuse', 2, 'active', 20);
    await db.insert(auditLog).values([row('claim', 20, 2, '@bob'), row('takedown', 21, 9, '@admin')]);
    const p = (await getPublicPod(deps, 'gp-reuse'))!;
    expect(p.owner).toBe('b****');
    expect(p.history).toEqual([
      { action: 'claimed', at: t(20).toISOString(), by: '@b****' },
      { action: 'taken-down', at: t(21).toISOString(), by: 'Podu' },
    ]);
    expect(JSON.stringify(p)).not.toContain('alice');
  });
  describe('lastScan', () => {
    const scan = (safe_browsing: unknown, at = t(16).toISOString()) => ({ at, safe_browsing, resolves: { ok: false, detail: 'host-secret 203.0.113.9' } });
    it('is null when the pod has never been scanned', async () => {
      await mk('ls-none', 1, 'active', 16);
      expect((await getPublicPod(deps, 'ls-none'))!.lastScan).toBeNull();
    });
    it('is clean when Safe Browsing found no match, and never returns the resolves detail', async () => {
      await mk('ls-clean', 1, 'broken', 16, { lastScan: scan(false) });
      const p = (await getPublicPod(deps, 'ls-clean'))!;
      expect(p.lastScan).toEqual({ at: t(16).toISOString(), clean: true });
      expect(JSON.stringify(p)).not.toContain('host-secret');
      expect(JSON.stringify(p)).not.toContain('resolves');
    });
    it('is flagged when Safe Browsing matched', async () => {
      await mk('ls-flag', 1, 'active', 16, { lastScan: scan(true) });
      expect((await getPublicPod(deps, 'ls-flag'))!.lastScan).toEqual({ at: t(16).toISOString(), clean: false });
    });
    it('is null for a taken-down pod', async () => {
      await mk('ls-down', 1, 'suspended', 16, { lastScan: scan(true) });
      expect((await getPublicPod(deps, 'ls-down'))!.lastScan).toBeNull();
    });
    it('is null for unknown shapes', async () => {
      const bad: unknown[] = [scan('maybe'), scan(null), scan(false, 'not a date'), { safe_browsing: false }, 'scanned', [1], scan({ matches: [] })];
      for (const [i, v] of bad.entries()) {
        await mk(`ls-bad-${i}`, 1, 'active', 16, { lastScan: v });
        expect((await getPublicPod(deps, `ls-bad-${i}`))!.lastScan).toBeNull();
      }
    });
  });
});
