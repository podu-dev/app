import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { MemoryJournal, type JournalRow } from '@/lib/dns/journal';
import { planRecordApply } from '@/lib/dns/plan';
import { isProtectedName } from '@/lib/dns/protected';
import type { RecordSet } from '@/lib/pods/records';

const BASE = 'https://spaceship.test/api/v1';
const cfg: SpaceshipConfig = { apiKey: 'K', apiSecret: 'S', domain: 'podu.dev', baseUrl: BASE, dryRun: false };
type Item = { type: string; name: string; [k: string]: unknown };
const custom = { group: { type: 'custom' } };
const j = (podId: number, type: JournalRow['type'], name: string, value: string): JournalRow => ({ podId, type, name, value });
const same = (x: Item, y: Item) => x.type === y.type && x.name.toLowerCase() === y.name.toLowerCase() && ['address', 'cname', 'value'].every((f) => x[f] === y[f]);

function server(zone: Item[], opts: { pageSize?: number; onGet?: (skip: number, zone: Item[]) => void } = {}) {
  const calls: { method: string; body?: unknown }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, body });
    if (method === 'GET') {
      const u = new URL(String(input));
      const skip = Number(u.searchParams.get('skip'));
      opts.onGet?.(skip, zone);
      const take = Math.min(Number(u.searchParams.get('take')), opts.pageSize ?? 100);
      return new Response(JSON.stringify({ items: zone.slice(skip, skip + take), total: zone.length }), { status: 200 });
    }
    if (method === 'PUT') { for (const it of body.items) if (!zone.some((z) => same(z, it))) zone.push({ ...it, ...custom }); }
    if (method === 'DELETE') for (const it of body as Item[]) { const i = zone.findIndex((z) => same(z, it)); if (i >= 0) zone.splice(i, 1); }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { impl, calls, zone };
}

describe('Spaceship provider: adversarial scope and name checks', () => {
  beforeEach(() => { for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it('case/dot tricks on pod name and set names', async () => {
    for (const [pod, sets] of [
      ['bob', [{ relativeName: 'alice', type: 'CNAME', values: ['x.example.com'] }]],
      ['bob', [{ relativeName: 'BOB.', type: 'CNAME', values: ['x.example.com'] }]],
      ['bob', [{ relativeName: 'bob', type: 'CNAME', values: ['x.example.com'] }, { relativeName: 'www.bob.', type: 'TXT', values: ['x'] }]],
      ['WWW', [{ relativeName: 'www', type: 'CNAME', values: ['x.example.com'] }]],
      ['www.', [{ relativeName: 'www.', type: 'CNAME', values: ['x.example.com'] }]],
      [' autodiscover', [{ relativeName: ' autodiscover', type: 'CNAME', values: ['x.example.com'] }]],
      ['bob', [{ relativeName: 'x..bob', type: 'TXT', values: ['x'] }]],
      ['@', [{ relativeName: '@', type: 'TXT', values: ['x'] }]],
      ['podu.dev', [{ relativeName: 'podu.dev', type: 'TXT', values: ['x'] }]],
      ['*', [{ relativeName: '*', type: 'A', values: ['203.0.113.5'] }]],
    ] as [string, RecordSet[]][]) {
      const s = server([]);
      await expect(new SpaceshipDnsProvider(cfg, new MemoryJournal(), s.impl).applyPod(7, pod, sets), `${pod} ${JSON.stringify(sets)}`).rejects.toThrow();
      expect(s.calls.filter((c) => c.method !== 'GET'), pod).toHaveLength(0);
    }
  });

  it('planRecordApply never deletes a record journaled to this pod outside its scope', () => {
    const plan = planRecordApply(7, 'alice', [{ relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'] }],
      [{ type: 'CNAME', name: 'bob', value: 'b.vercel.app' }, { type: 'CNAME', name: 'alice', value: 'a.vercel.app' }],
      [j(7, 'CNAME', 'bob', 'b.vercel.app'), j(7, 'CNAME', 'alice', 'a.vercel.app')]);
    expect(plan.deletes).toEqual([]);
  });

  it('protected names: odd forms', () => {
    for (const n of ['WWW', 'www.', ' www ', '_smtp._tls', 'Selector1._DomainKey', '*', 'x.*', 'mail', 'MTA-STS', 'a._domainkey', 'x.a._domainkey.b', '_psl', '_vercel', '_DMARC.'])
      expect(isProtectedName(n), n).toBe(true);
    for (const n of ['alice', '_vercel.alice', '_dmarc.alice', 'a._domainkey.b']) expect(isProtectedName(n), n).toBe(false);
  });

  it('PUT never carries a record whose name differs from the canonical in-scope name', async () => {
    const s = server([]);
    await new SpaceshipDnsProvider(cfg, new MemoryJournal(), s.impl).applyPod(7, 'Alice', [{ relativeName: 'ALICE', type: 'A', values: ['203.0.113.5'] }, { relativeName: '_V.Alice', type: 'TXT', values: ['Tok'] }]);
    const put = s.calls.find((c) => c.method === 'PUT')?.body as { items: Item[] };
    expect(put.items.map((i) => i.name)).toEqual(['alice', '_v.alice']);
  });

  describe('TXT on the pod name, _dmarc.<pod> and <selector>._domainkey.<pod> follow journal ownership', () => {
    const want: RecordSet[] = [
      { relativeName: 'alice', type: 'A', values: ['203.0.113.5'] },
      { relativeName: 'alice', type: 'TXT', values: ['v=spf1 mx -all'] },
      { relativeName: '_dmarc.alice', type: 'TXT', values: ['v=DMARC1; p=none'] },
      { relativeName: 's1._domainkey.alice', type: 'TXT', values: ['p=AbC'] },
      { relativeName: 'tok1._domainkey.alice', type: 'CNAME', values: ['tok1.dkim.amazonses.com'] },
    ];
    const writes = (s: ReturnType<typeof server>) => s.calls.filter((c) => c.method !== 'GET');

    it.each([
      ['a hand-made TXT on the pod name', { type: 'TXT', name: 'alice', value: 'hand-made', ...custom }],
      ['a hand-made _dmarc.<pod>', { type: 'TXT', name: '_dmarc.alice', value: 'v=DMARC1; p=reject', ...custom }],
      ['a hand-made DKIM TXT', { type: 'TXT', name: 's1._domainkey.alice', value: 'p=other', ...custom }],
      ['a hand-made DKIM CNAME', { type: 'CNAME', name: 'tok1._domainkey.alice', cname: 'x.example.com', ...custom }],
    ])('%s at a needed name refuses the whole write: nothing written, nothing journaled', async (_, foreign) => {
      const s = server([foreign as Item]);
      const journal = new MemoryJournal();
      await expect(new SpaceshipDnsProvider(cfg, journal, s.impl).applyPod(7, 'alice', want)).rejects.toThrow('Name is held by a record Podu does not manage');
      expect(writes(s)).toHaveLength(0);
      expect(s.zone).toEqual([foreign]);
      expect(await journal.forPod(7)).toEqual([]);
    });

    it.each([
      ['TXT', 'alice', 'v=spf1 -all'],
      ['TXT', '_dmarc.alice', 'v=DMARC1; p=none'],
      ['TXT', 's1._domainkey.alice', 'p=AbC'],
      ['CNAME', 'tok1._domainkey.alice', 'tok1.dkim.amazonses.com'],
    ] as const)('a %s at %s journaled to another pod is refused, untouched', async (type, name, value) => {
      const item = type === 'CNAME' ? { type, name, cname: value, ...custom } : { type, name, value, ...custom };
      const s = server([item]);
      const journal = new MemoryJournal();
      await journal.record([j(9, type, name, value)]);
      await expect(new SpaceshipDnsProvider(cfg, journal, s.impl).applyPod(7, 'alice', want)).rejects.toThrow('Name is held by another pod');
      expect(writes(s)).toHaveLength(0);
      expect(s.zone).toEqual([item]);
    });

    it('a hand-made record at an email-auth name the pod no longer wants is never deleted; the pod’s own are', async () => {
      const handMade = { type: 'TXT', name: 's2._domainkey.alice', value: 'p=hand', ...custom };
      const s = server([handMade]);
      const journal = new MemoryJournal();
      const p = new SpaceshipDnsProvider(cfg, journal, s.impl);
      await p.applyPod(7, 'alice', want);
      expect(s.zone).toHaveLength(6);
      // MX removed: the pod keeps only its A record. Its own SPF, DMARC and DKIM go; the hand-made key stays.
      await p.applyPod(7, 'alice', [want[0]]);
      expect(s.zone.map((z) => `${z.type} ${z.name}`).sort()).toEqual(['A alice', 'TXT s2._domainkey.alice']);
      await p.deletePod(7);
      expect(s.zone).toEqual([handMade]);
    });
  });
});
