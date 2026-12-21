import { describe, it, expect, vi, afterEach } from 'vitest';
import { AzureDnsProvider, SHARED_RETRIES, SHARED_TAG, type AzureConfig } from '@/lib/dns/azure';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { MemoryJournal } from '@/lib/dns/journal';
import { planSync } from '@/lib/dns/plan';
import { assertSharedLabel, isProtectedName } from '@/lib/dns/protected';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { DnsError, SHARED_FENCE_LOST } from '@/lib/dns/types';
import { CNAME, spaceshipServer, TXT } from '../cron/spaceship-server';

const V1 = 'vc-domain-verify=alice.podu.dev,4548a860cfcb9bfe65da';
const V2 = 'vc-domain-verify=bob.podu.dev,8714de49a37072bf64ce';
const HAND = 'vc-domain-verify=example.com,0d2cc53b3d3dfdcdaf4b';
/** The caller still holds the lease. */
const mine = () => true;

afterEach(() => vi.restoreAllMocks());

describe('shared label guard', () => {
  it('allows only the exact preset label, never a pod path or anything else', () => {
    expect(() => assertSharedLabel('_vercel')).not.toThrow();
    for (const bad of ['_VERCEL', '_vercel.', 'x._vercel', '_vercel.alice', '_netlify', '@', '', 'alice', '_dmarc']) {
      expect(() => assertSharedLabel(bad), bad).toThrow('Not a shared verification name');
    }
    // The pod guard still treats it as protected.
    expect(isProtectedName('_vercel')).toBe(true);
  });

  it('_vercel through applyPod throws for every provider', async () => {
    const set = [{ relativeName: '_vercel', type: 'TXT' as const, values: [V1] }];
    await expect(new FakeDnsProvider().applyPod(1, '_vercel', set)).rejects.toThrow('Protected name');
    const s = spaceshipServer();
    const sp = new SpaceshipDnsProvider(spCfg, new MemoryJournal(), s.impl);
    await expect(sp.applyPod(1, '_vercel', set)).rejects.toThrow('Protected name');
    expect(s.calls).toHaveLength(0);
  });
});

describe('FakeDnsProvider.applyShared', () => {
  it('adds and removes only its own values and never touches hand-made ones', async () => {
    const dns = new FakeDnsProvider();
    dns.handmade.set('_vercel', [HAND]);
    await dns.applyShared('_vercel', [{ value: V1, podId: 1 }, { value: V2, podId: 2 }, { value: HAND, podId: 3 }], mine);
    expect(dns.sharedValues('_vercel')).toEqual([HAND, V1, V2].sort());
    // HAND was hand-made already: it is not adopted, so removing it from the wanted list leaves it.
    expect([...(dns.shared.get('_vercel')?.keys() ?? [])].sort()).toEqual([V1, V2].sort());
    await dns.applyShared('_vercel', [{ value: V2, podId: 2 }], mine);
    expect(dns.sharedValues('_vercel')).toEqual([HAND, V2].sort());
    await dns.applyShared('_vercel', [], mine);
    expect(dns.sharedValues('_vercel')).toEqual([HAND]);
  });

  it('refuses any other label', async () => {
    await expect(new FakeDnsProvider().applyShared('alice', [], mine)).rejects.toThrow('Not a shared verification name');
  });
});

// ---------------------------------------------------------------------------------------------------------------

const azCfg: AzureConfig = { tenantId: 't', clientId: 'c', clientSecret: 'SECRET', subscriptionId: 's', resourceGroup: 'rg', zone: 'podu.dev', dryRun: false };
const SET_URL = 'https://management.azure.com/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/dnsZones/podu.dev/TXT/_vercel?api-version=2018-05-01';
type Call = { method: string; url: string; body?: string; headers: Record<string, string> };

/** An Azure stub holding one TXT set at `_vercel` with an etag that changes on every write. */
function azure(initial: { tag?: string; values: string[] } | null, opts: { conflicts?: number } = {}) {
  let set = initial ? { etag: 'e0', tag: initial.tag, values: [...initial.values] } : null;
  let version = 0;
  let conflicts = opts.conflicts ?? 0;
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? String(init.body) : undefined, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(c);
    if (c.url.startsWith('https://login.microsoftonline.com/')) return Response.json({ access_token: 'tok', expires_in: 3599 });
    expect(c.url).toBe(SET_URL);
    if (c.method === 'GET') {
      if (!set) return new Response('{}', { status: 404 });
      return Response.json({ name: '_vercel', type: 'Microsoft.Network/dnszones/TXT', etag: set.etag, properties: { metadata: set.tag ? { 'managed-by': set.tag } : undefined, TXTRecords: set.values.map((v) => ({ value: [v] })) } });
    }
    const ifMatch = c.headers['If-Match'];
    const ifNone = c.headers['If-None-Match'];
    const ok = conflicts === 0 && (ifMatch ? set?.etag === ifMatch : ifNone === '*' ? set === null : true);
    if (conflicts > 0) {
      conflicts--;
      // Someone else changed the set between our GET and our write.
      if (set) set.etag = `other-${++version}`;
    }
    if (!ok) return new Response('{}', { status: 412 });
    if (c.method === 'DELETE') {
      set = null;
      return new Response(null, { status: 200 });
    }
    const body = JSON.parse(c.body!) as { properties: { metadata: Record<string, string>; TXTRecords: { value: string[] }[] } };
    set = { etag: `e${++version}`, tag: body.properties.metadata['managed-by'], values: body.properties.TXTRecords.map((r) => r.value.join('')) };
    return Response.json({}, { status: 200 });
  });
  const writes = () => calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE');
  return { impl: impl as unknown as typeof fetch, calls, writes, current: () => set };
}

describe('AzureDnsProvider.applyShared', () => {
  it('creates the set with If-None-Match, tagged podu-shared (no pod id), values sorted', async () => {
    const m = azure(null);
    await new AzureDnsProvider(azCfg, m.impl).applyShared('_vercel', [{ value: V2, podId: 2 }, { value: V1, podId: 1 }], mine);
    const [put] = m.writes();
    expect(put.method).toBe('PUT');
    expect(put.headers['If-None-Match']).toBe('*');
    const body = JSON.parse(put.body!);
    expect(body.properties.metadata).toEqual({ 'managed-by': SHARED_TAG });
    expect(body.properties.TXTRecords).toEqual([{ value: [V1] }, { value: [V2] }]);
    expect(m.current()).toMatchObject({ tag: 'podu-shared', values: [V1, V2] });
  });

  it('rewrites a tagged set with If-Match and does nothing when it already matches', async () => {
    const m = azure({ tag: 'podu-shared', values: [V1] });
    const p = new AzureDnsProvider(azCfg, m.impl);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }, { value: V2, podId: 2 }], mine);
    expect(m.writes()).toHaveLength(1);
    expect(m.writes()[0].headers['If-Match']).toBe('e0');
    await p.applyShared('_vercel', [{ value: V2, podId: 2 }, { value: V1, podId: 1 }], mine);
    expect(m.writes()).toHaveLength(1);
  });

  it('deletes the tagged set (If-Match) when no value is wanted', async () => {
    const m = azure({ tag: 'podu-shared', values: [V1] });
    await new AzureDnsProvider(azCfg, m.impl).applyShared('_vercel', [], mine);
    expect(m.writes().map((c) => [c.method, c.headers['If-Match']])).toEqual([['DELETE', 'e0']]);
    expect(m.current()).toBeNull();
  });

  it('never overwrites or deletes an untagged (hand-made) set or one tagged for a pod', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const tag of [undefined, 'podu', 'someone']) {
      const m = azure({ tag, values: [HAND] });
      const p = new AzureDnsProvider(azCfg, m.impl);
      await expect(p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine)).rejects.toMatchObject({ retryable: false, message: 'Name is held by a record Podu does not manage' });
      await expect(p.applyShared('_vercel', [], mine)).rejects.toBeInstanceOf(DnsError);
      expect(m.writes()).toHaveLength(0);
      expect(m.current()?.values).toEqual([HAND]);
    }
  });

  it('re-reads and retries after a 412, a bounded number of times', async () => {
    const m = azure({ tag: 'podu-shared', values: [V1] }, { conflicts: 2 });
    await new AzureDnsProvider(azCfg, m.impl).applyShared('_vercel', [{ value: V1, podId: 1 }, { value: V2, podId: 2 }], mine);
    expect(m.writes()).toHaveLength(3);
    expect(m.current()?.values).toEqual([V1, V2]);

    const busy = azure({ tag: 'podu-shared', values: [V1] }, { conflicts: 100 });
    await expect(new AzureDnsProvider(azCfg, busy.impl).applyShared('_vercel', [{ value: V2, podId: 2 }], mine)).rejects.toMatchObject({ retryable: true });
    expect(busy.writes()).toHaveLength(SHARED_RETRIES + 1);
  });

  it('dry run logs and throws the retryable dry-run error without writing; refuses other labels before any call', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const m = azure(null);
    const p = new AzureDnsProvider({ ...azCfg, dryRun: true }, m.impl);
    await expect(p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine)).rejects.toMatchObject({ message: 'DNS dry run: not applied', retryable: true });
    expect(m.writes()).toHaveLength(0);
    expect(info).toHaveBeenCalledWith('[dns dry-run] PUT TXT/_vercel');
    const calls = m.calls.length;
    await expect(p.applyShared('_dmarc', [], mine)).rejects.toThrow('Not a shared verification name');
    expect(m.calls).toHaveLength(calls);
  });
});

// ---------------------------------------------------------------------------------------------------------------

const spCfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.example/api/v1', dryRun: false };

describe('SpaceshipDnsProvider.applyShared', () => {
  it('adds missing values (journal first, owning pod id), removes only journaled ones, leaves hand-made values', async () => {
    const s = spaceshipServer([TXT('_vercel', HAND), CNAME('alice', 'a.vercel.app')]);
    const journal = new MemoryJournal();
    const p = new SpaceshipDnsProvider(spCfg, journal, s.impl);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }, { value: V2, podId: 2 }], mine);
    expect(s.zone.filter((z) => z.name === '_vercel').map((z) => z.value).sort()).toEqual([HAND, V1, V2].sort());
    expect(journal.rows.map((r) => [r.podId, r.name, r.value]).sort()).toEqual([[1, '_vercel', V1], [2, '_vercel', V2]]);
    const put = s.writes().find((c) => c.method === 'PUT')!;
    expect(put.body).toEqual({ items: [{ type: 'TXT', name: '_vercel', value: V1, ttl: 300 }, { type: 'TXT', name: '_vercel', value: V2, ttl: 300 }] });

    await p.applyShared('_vercel', [], mine);
    expect(s.zone.filter((z) => z.name === '_vercel').map((z) => z.value)).toEqual([HAND]);
    expect(journal.rows).toEqual([]);
    expect(s.zone.some((z) => z.name === 'alice')).toBe(true);
  });

  it('never adopts a hand-made value equal to a wanted one', async () => {
    const s = spaceshipServer([TXT('_vercel', V1)]);
    const journal = new MemoryJournal();
    const p = new SpaceshipDnsProvider(spCfg, journal, s.impl);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    expect(s.writes()).toHaveLength(0);
    expect(journal.rows).toEqual([]);
    await p.applyShared('_vercel', [], mine);
    expect(s.zone.map((z) => z.value)).toEqual([V1]);
  });

  it('is idempotent: a second run only lists', async () => {
    const s = spaceshipServer();
    const p = new SpaceshipDnsProvider(spCfg, new MemoryJournal(), s.impl);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    const writes = s.writes().length;
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    expect(s.writes()).toHaveLength(writes);
  });

  it('moves a wanted value journaled to another pod id (a name claimed again)', async () => {
    const s = spaceshipServer([TXT('_vercel', V1)]);
    const journal = new MemoryJournal();
    journal.rows.push({ podId: 9, type: 'TXT', name: '_vercel', value: V1 });
    await new SpaceshipDnsProvider(spCfg, journal, s.impl).applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    expect(journal.rows.map((r) => [r.podId, r.value])).toEqual([[1, V1]]);
    expect(s.writes()).toHaveLength(0);
  });

  it('deletePod leaves the shared rows and records alone (no protected-name error)', async () => {
    const s = spaceshipServer();
    const journal = new MemoryJournal();
    const p = new SpaceshipDnsProvider(spCfg, journal, s.impl);
    await p.applyPod(1, 'alice', [{ relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'] }]);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    await p.deletePod(1);
    expect(s.zone.map((z) => [z.name, z.type])).toEqual([['_vercel', 'TXT']]);
    expect(journal.rows.map((r) => r.name)).toEqual(['_vercel']);
    expect((await p.listManaged()).map((m) => m.relativeName)).toEqual([]);
  });

  it('the pod drift plan never deletes or drops shared values', () => {
    const plan = planSync({ desired: new Map(), zone: [{ type: 'TXT', name: '_vercel', value: V1 }], journal: [{ podId: 1, type: 'TXT', name: '_vercel', value: V1 }, { podId: 2, type: 'TXT', name: '_vercel', value: V2 }] });
    expect(plan).toMatchObject({ deletes: [], dropJournal: [], capped: false });
  });

  it('dry run plans without writing anything, journal included', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const s = spaceshipServer();
    const journal = new MemoryJournal();
    const p = new SpaceshipDnsProvider({ ...spCfg, dryRun: true }, journal, s.impl);
    await expect(p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine)).rejects.toMatchObject({ message: 'DNS dry run: not applied', retryable: true });
    expect(s.writes()).toHaveLength(0);
    expect(journal.rows).toEqual([]);
  });
});

describe('write fence (the caller lost its lease)', () => {
  const lost = () => false;

  it('fake: writes nothing and throws the retryable error; a set already right needs no fence', async () => {
    const dns = new FakeDnsProvider();
    await expect(dns.applyShared('_vercel', [{ value: V1, podId: 1 }], lost)).rejects.toMatchObject({ message: SHARED_FENCE_LOST, retryable: true });
    expect(dns.sharedValues('_vercel')).toEqual([]);
    await dns.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    await dns.applyShared('_vercel', [{ value: V1, podId: 1 }], lost);
    await expect(dns.applyShared('_vercel', [], lost)).rejects.toMatchObject({ message: SHARED_FENCE_LOST });
    expect(dns.sharedValues('_vercel')).toEqual([V1]);
  });

  it('Azure: checked before every write, the 412 retry included', async () => {
    const m = azure({ tag: 'podu-shared', values: [V1] }, { conflicts: 1 });
    let checks = 0;
    const fence = () => ++checks === 1;
    await expect(new AzureDnsProvider(azCfg, m.impl).applyShared('_vercel', [{ value: V2, podId: 2 }], fence)).rejects.toMatchObject({ message: SHARED_FENCE_LOST, retryable: true });
    expect(m.writes()).toHaveLength(1); // the first PUT (refused with 412); the retry never went out
    expect(m.current()?.values).toEqual([V1]);
    const del = azure({ tag: 'podu-shared', values: [V1] });
    await expect(new AzureDnsProvider(azCfg, del.impl).applyShared('_vercel', [], lost)).rejects.toMatchObject({ message: SHARED_FENCE_LOST });
    expect(del.writes()).toHaveLength(0);
  });

  it('Spaceship: checked after the listing, before the DELETE, the journal rows and the PUT', async () => {
    const s = spaceshipServer();
    const journal = new MemoryJournal();
    const p = new SpaceshipDnsProvider(spCfg, journal, s.impl);
    await p.applyShared('_vercel', [{ value: V1, podId: 1 }], mine);
    await expect(p.applyShared('_vercel', [{ value: V2, podId: 2 }], lost)).rejects.toMatchObject({ message: SHARED_FENCE_LOST, retryable: true });
    expect(s.zone.map((z) => z.value)).toEqual([V1]);
    expect(journal.rows.map((r) => r.value)).toEqual([V1]);
    // Passes for the DELETE, then runs out before the journal rows and PUT of the new value.
    let checks = 0;
    await expect(p.applyShared('_vercel', [{ value: V2, podId: 2 }], () => ++checks === 1)).rejects.toMatchObject({ message: SHARED_FENCE_LOST });
    expect(s.zone).toEqual([]);
    expect(journal.rows).toEqual([]);
  });
});
