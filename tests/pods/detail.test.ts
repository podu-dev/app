import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db';
import { auditLog, dnsRecords, mxRequests, nsRequests, pods, providerAccounts, sharedTxt, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { getMyPodDetail } from '@/lib/pods/detail';
import { DNS_TTL_SECONDS } from '@/lib/pods/constants';

const NOW = new Date('2026-11-23T10:00:00.000Z');
const DAY = 86_400_000;
const ALICE = { id: 601, login: 'alice' };
const BOB = { id: 602, login: 'bob' };
const CAROL = { id: 1_000_000_000_000_603, login: 'carol' }; // first signed in with GitLab
let db: Db;
const deps = () => ({ db, dns: new FakeDnsProvider(), now: () => NOW });

async function pod(name: string, userId: number, over: Partial<typeof pods.$inferInsert> = {}): Promise<number> {
  const [r] = await db
    .insert(pods)
    .values({ name, userId, host: 'vercel', status: 'active', records: { '@': { CNAME: 'alice.vercel.app' }, _discord: { TXT: ['dh=0abc'] } }, createdAt: new Date(NOW.getTime() - 3 * DAY), ...over })
    .returning({ id: pods.id });
  return r.id;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: ALICE.id, login: ALICE.login, ghCreatedAt: new Date('2020-01-01') },
    { id: BOB.id, login: BOB.login, ghCreatedAt: new Date('2020-01-01') },
    { id: CAROL.id, login: CAROL.login, ghCreatedAt: new Date('2020-01-01') },
  ]);
  await db.insert(providerAccounts).values([
    { userId: CAROL.id, provider: 'gitlab', providerAccountId: '603', login: 'carol', accountCreatedAt: new Date('2020-01-01') },
    { userId: CAROL.id, provider: 'github', providerAccountId: '9603', login: 'carol-gh', accountCreatedAt: new Date('2021-01-01') },
  ]);
});

describe('getMyPodDetail: everything the pod page shows, loaded with the ownership check', () => {
  it("null for someone else's pod and for no such pod", async () => {
    await pod('bobs', BOB.id);
    expect(await getMyPodDetail(deps(), ALICE, 'bobs')).toBeNull();
    expect(await getMyPodDetail(deps(), ALICE, 'nothing-here')).toBeNull();
  });

  it('records with their sync state from the journal (Spaceship) and the fixed TTL', async () => {
    const id = await pod('synced', ALICE.id, { records: { '@': { CNAME: 'alice.vercel.app' }, _discord: { TXT: ['dh=0abc'] } } });
    await db.insert(dnsRecords).values({ podId: id, type: 'CNAME', name: 'synced', value: 'alice.vercel.app' });
    const d = (await getMyPodDetail(deps(), ALICE, 'synced', { journaled: true }))!;
    expect(d.ttlSeconds).toBe(DNS_TTL_SECONDS);
    expect(d.records).toEqual([
      { name: 'synced', type: 'CNAME', value: 'alice.vercel.app', sync: { kind: 'live' } },
      { name: '_discord.synced', type: 'TXT', value: 'dh=0abc', sync: { kind: 'waiting' } },
    ]);
  });

  it('without a journal the pod row answers; a permanent refusal shows a plain reason, never the raw error', async () => {
    await pod('refused', ALICE.id, { status: 'pending', dnsError: 'permanent: Spaceship PUT failed with status 422 token=abc' });
    const d = (await getMyPodDetail(deps(), ALICE, 'refused', { journaled: false }))!;
    expect(d.records.map((r) => r.sync)).toEqual([
      { kind: 'refused', reason: 'the DNS provider turned it down' },
      { kind: 'refused', reason: 'the DNS provider turned it down' },
    ]);
    expect(JSON.stringify(d)).not.toContain('token=abc');
    expect(d.pod.state.key).toBe('needs-attention');
  });

  it("this pod's email and nameserver requests only", async () => {
    const id = await pod('mailme', ALICE.id, { host: 'server', records: { '@': { A: ['203.0.113.10'] } } });
    const other = await pod('elsewhere', ALICE.id);
    await db.insert(mxRequests).values({ podId: id, mailServers: [{ priority: 10, host: 'mx.example.com' }], provider: 'Example Mail', reason: 'Team email please', status: 'open', createdAt: NOW });
    await db.insert(nsRequests).values({ podId: other, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Own DNS please', status: 'open', createdAt: NOW });
    const d = (await getMyPodDetail(deps(), ALICE, 'mailme'))!;
    expect(d.mx).toHaveLength(1);
    expect(d.mx[0]).toMatchObject({ podName: 'mailme', provider: 'Example Mail', status: 'open' });
    expect(d.ns).toEqual([]);
  });

  it('Public record: what Look up shows and the public record, with the shared verification values', async () => {
    const id = await pod('public', ALICE.id);
    await db.insert(sharedTxt).values({ podId: id, label: '_vercel', value: 'vc-domain-verify=public.podu.dev,abc', expiresAt: new Date(NOW.getTime() + 5 * DAY) });
    const d = (await getMyPodDetail(deps(), ALICE, 'public'))!;
    expect(d.publicPod).toMatchObject({ name: 'public', owner: 'al****e', status: 'live' });
    expect(d.publicRecord).toEqual({
      name: 'public',
      owner: { github: 'al****e' },
      records: { '@': { CNAME: 'alice.vercel.app' }, _discord: { TXT: ['dh=0abc'] } },
      claimed: new Date(NOW.getTime() - 3 * DAY).toISOString().slice(0, 10),
      verification: [{ name: '_vercel.podu.dev', value: 'vc-domain-verify=public.podu.dev,abc' }],
    });
  });

  it('the owner as the account they first signed in with: a GitLab-first user is keyed gitlab, an older user github', async () => {
    await pod('labpod', CAROL.id);
    const c = (await getMyPodDetail(deps(), CAROL, 'labpod'))!;
    // The owner's page shows exactly what is public, so the username is masked there too.
    expect(c.owner).toEqual({ provider: 'gitlab', login: 'ca****l' });
    expect(c.publicRecord).toMatchObject({ owner: { gitlab: 'ca****l' } });
    expect(c.publicPod).toMatchObject({ owner: 'ca****l', ownerProvider: 'gitlab' });
    const a = (await getMyPodDetail(deps(), ALICE, 'public'))!;
    expect(a.owner).toEqual({ provider: 'github', login: 'al****e' }); // no sign-in rows: from before them, so GitHub
    expect(a.publicRecord).toMatchObject({ owner: { github: 'al****e' } });
  });

  it('a taken-down pod: no records listed, no public record; Activity still there', async () => {
    await pod('downed', ALICE.id, { status: 'suspended' });
    await db.insert(auditLog).values({ userId: 900, actor: '@adm', action: 'takedown', podName: 'downed', after: { reason: 'report', note: 'x' }, createdAt: NOW });
    const d = (await getMyPodDetail(deps(), ALICE, 'downed'))!;
    expect(d.records).toEqual([]);
    expect(d.publicRecord).toBeNull();
    expect(d.publicPod?.status).toBe('taken-down');
    expect(d.activity.map((a) => [a.actor, a.text])).toEqual([['Podu admin', 'Taken down after an abuse report.']]);
  });

  it('a reserved pod has a public record as reserved', async () => {
    await pod('waiting', ALICE.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(NOW.getTime() + 9 * DAY) });
    const d = (await getMyPodDetail(deps(), ALICE, 'waiting'))!;
    expect(d.pod.state).toMatchObject({ key: 'reserved', daysLeft: 9 });
    expect(d.publicRecord).toMatchObject({ status: 'reserved', records: {} });
    expect(d.publicRecord).not.toHaveProperty('host');
  });
});
