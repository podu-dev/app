/**
 * Independent review probes for automatic IP updates: address and hostname parsing edge cases, an owner's edit racing
 * an update, what a DNS refusal leaves behind, and two updates at once.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/deps', () => ({ getDeps: () => null }));
vi.mock('@/auth', () => ({ auth: async () => null }));
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DnsError } from '@/lib/dns/types';
import { auditLog, podDdnsTokens, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { createDdnsToken, ddnsUpdate, pickAddress } from '@/lib/pods/ddns';
import { basicAuth, podOfHostname } from '@/lib/api/ddns';
import { claimPod, repointAddress, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';

const START = new Date('2027-04-01T12:00:00Z');
const DAY = 86_400_000;
const MIN = 60_000;
let db: Db;
let uid = 71_000;
let seq = 0;
let now = START;

beforeAll(async () => {
  db = await createTestDb();
});

async function mkUser(): Promise<SessionUser> {
  const id = ++uid;
  const login = `rev${id}`;
  await db.insert(users).values({ id, login, ghCreatedAt: new Date(START.getTime() - 400 * DAY) });
  return { id, login };
}
function mkDeps(over: Partial<Deps> = {}) {
  const dns = new FakeDnsProvider();
  return { dns, deps: { db, dns, now: () => now, ...over } as Deps };
}
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];

async function homePod(deps: Deps, ip = '8.8.4.10') {
  const user = await mkUser();
  const name = `rv${++seq}`;
  expect(await claimPod(deps, user, { name })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, name, { host: 'server', target: ip })).toMatchObject({ ok: true });
  const t = await createDdnsToken(deps, user, name);
  if (!t.ok) throw new Error(t.error);
  return { user, name, token: t.token };
}

describe('address forms', () => {
  it.each([
    ['010.1.1.1'],
    ['0x8.8.8.8'],
    ['134744072'],
    ['8.8.8'],
    ['8.8.8.8.'],
    ['0.0.0.0'],
    ['255.255.255.255'],
    ['100.64.0.1'],
    ['127.0.0.1'],
    ['169.254.1.1'],
    ['224.0.0.1'],
    ['192.0.2.1'],
    ['8.8.8.8 8.8.4.4'],
  ])('refuses %s', (sent) => {
    expect(pickAddress(sent, '9.9.9.9')).toHaveProperty('refused');
  });
  it('accepts spaces around a single address and an IPv6 one beside it', () => {
    expect(pickAddress(' 8.8.8.8 ', null)).toEqual({ ip: '8.8.8.8' });
    expect(pickAddress('2001:db8::1, 8.8.8.8', null)).toEqual({ ip: '8.8.8.8' });
  });
  it('two IPv4 addresses are refused', () => {
    expect(pickAddress('8.8.8.8,8.8.4.4', null)).toHaveProperty('refused');
  });
  it('a mapped IPv6 sent value is not taken as IPv4; a private caller is refused', () => {
    expect(pickAddress('::ffff:8.8.8.8', null)).toHaveProperty('refused');
    expect(pickAddress(null, '10.0.0.5')).toHaveProperty('refused');
    expect(pickAddress('', '::ffff:10.0.0.5')).toHaveProperty('refused');
  });
});

describe('hostname and Basic auth forms', () => {
  it('hostname: case and trailing dot ok; sub-names, foreign zones, look-alikes refused', () => {
    expect(podOfHostname('Home.PODU.dev.')).toBe('home');
    for (const h of ['a.home.podu.dev', 'home.podu.dev.evil.com', 'home.podu.dev:443', 'home.podu.devx', 'hοme.podu.dev', '-home.podu.dev', 'podu.dev', '.podu.dev']) {
      expect(podOfHostname(h)).toBeNull();
    }
  });
  it('Basic: the password keeps any colons; an empty user parses; no colon or bad base64 is null', () => {
    const b = (s: string) => `Basic ${Buffer.from(s).toString('base64')}`;
    expect(basicAuth(b('home:pa:ss'))).toEqual({ user: 'home', pass: 'pa:ss' });
    expect(basicAuth(b(':tok'))).toEqual({ user: '', pass: 'tok' });
    expect(basicAuth(b('nocolon'))).toBeNull();
    expect(basicAuth('Bearer abc')).toBeNull();
    expect(basicAuth(null)).toBe('none');
  });
});

describe('races and failures', () => {
  it('an update read before an owner edit never undoes that edit', async () => {
    const { deps } = mkDeps();
    const { user, name } = await homePod(deps, '8.8.4.20');
    const stale = await row(name);
    expect(await updatePod(deps, user, name, { host: 'server', target: '8.8.4.21' })).toMatchObject({ ok: true });
    const r = await repointAddress(deps, user, stale, '8.8.4.22', { actor: 'ddns' });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect((await row(name)).records['@'].A).toEqual(['8.8.4.21']);
  });

  it('a permanent DNS refusal keeps the old address; what it leaves for the next call', async () => {
    const { deps, dns } = mkDeps();
    const { name, token } = await homePod(deps, '8.8.4.30');
    now = new Date(now.getTime() + 10 * MIN);
    const orig = dns.applyPod.bind(dns);
    dns.applyPod = async () => {
      throw new DnsError('refused', false);
    };
    expect(await ddnsUpdate(deps, { token, podName: name, sent: '8.8.4.31', caller: null })).toMatchObject({ code: 'dnserr' });
    expect((await row(name)).records['@'].A).toEqual(['8.8.4.30']);
    dns.applyPod = orig;
    now = new Date(now.getTime() + MIN);
    // The refused write gives the token's 5-minute slot back, so a retry a minute later goes through.
    const [t] = await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, (await row(name)).id));
    expect(t.lastIpChangeAt).toBeNull();
    expect(await ddnsUpdate(deps, { token, podName: name, sent: '8.8.4.31', caller: null })).toMatchObject({ code: 'good', ip: '8.8.4.31' });
    expect((await row(name)).records['@'].A).toEqual(['8.8.4.31']);
  });

  it('a permanent DNS refusal restores an earlier change time, not clears it', async () => {
    const { deps, dns } = mkDeps();
    const { name, token } = await homePod(deps, '8.8.4.40');
    now = new Date(now.getTime() + 10 * MIN);
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.41', caller: null })).toMatchObject({ code: 'good' });
    const firstChange = now;
    now = new Date(now.getTime() + 6 * MIN);
    const orig = dns.applyPod.bind(dns);
    dns.applyPod = async () => {
      throw new DnsError('refused', false);
    };
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.42', caller: null })).toMatchObject({ code: 'dnserr' });
    dns.applyPod = orig;
    const [t] = await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, (await row(name)).id));
    expect(t.lastIpChangeAt?.getTime()).toBe(firstChange.getTime());
  });


  it('two calls at once with one token: at most one address change lands', async () => {
    const { deps } = mkDeps();
    const { name, token } = await homePod(deps, '8.8.4.50');
    now = new Date(now.getTime() + 10 * MIN);
    const [a, b] = await Promise.all([
      ddnsUpdate(deps, { token, sent: '8.8.4.51', caller: null }),
      ddnsUpdate(deps, { token, sent: '8.8.4.52', caller: null }),
    ]);
    const goods = [a, b].filter((x) => x.code === 'good');
    expect(goods.length).toBeLessThanOrEqual(1);
    const p = await row(name);
    const ups = await db.select().from(auditLog).where(eq(auditLog.podName, name));
    expect(ups.filter((u) => u.action === 'update' && u.actor === 'ddns').length).toBe(goods.length);
    if (goods.length) expect(p.records['@'].A).toEqual([goods[0].ip]);
  });

  it('the token row is never read back with its token: only the digest is stored', async () => {
    const { deps } = mkDeps();
    const { token, name } = await homePod(deps);
    const p = await row(name);
    const [t] = await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, p.id));
    expect(JSON.stringify(t)).not.toContain(token);
    expect(JSON.stringify(t)).not.toContain(token.slice(10));
  });
});
