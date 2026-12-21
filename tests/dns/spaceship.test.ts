import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpaceshipDnsProvider, spaceshipConfigFromEnv, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { DbJournal, MemoryJournal, type DnsJournal, type JournalRow } from '@/lib/dns/journal';
import { DnsError } from '@/lib/dns/types';
import type { RecordSet } from '@/lib/pods/records';
import { createTestDb } from '../helpers/db';

const BASE = 'https://spaceship.test/api/v1';
const URL_ = `${BASE}/dns/records/podu.dev`;
const cfg: SpaceshipConfig = { apiKey: 'KEY-123-SECRETISH', apiSecret: 'SECRET-456-VALUE', domain: 'podu.dev', baseUrl: BASE, dryRun: false };
const DETAIL = 'DETAIL-ECHO alice 203.0.113.99';

type Item = { type: string; name: string; [k: string]: unknown };
type Call = { method: string; url: string; body?: unknown; headers: Record<string, string>; signal?: AbortSignal | null };

const custom = { group: { type: 'custom' } };
const A = (name: string, address: string, extra: object = custom): Item => ({ type: 'A', name, address, ttl: 3600, ...extra });
const CNAME = (name: string, cname: string): Item => ({ type: 'CNAME', name, cname, ttl: 3600, ...custom });
const MX = (name: string, preference: number, exchange: string): Item => ({ type: 'MX', name, preference, exchange, ttl: 3600, ...custom });
const TXT = (name: string, value: string): Item => ({ type: 'TXT', name, value, ttl: 3600, ...custom });
const NS = (name: string, nameserver: string): Item => ({ type: 'NS', name, nameserver, ttl: 3600, ...custom });

const VALUE_FIELDS = ['address', 'cname', 'preference', 'exchange', 'nameserver', 'value'];
const sameRecord = (x: Item, y: Item) =>
  x.type.toUpperCase() === y.type.toUpperCase() &&
  x.name.toLowerCase() === y.name.toLowerCase() &&
  VALUE_FIELDS.every((f) => (x.type === 'TXT' ? x[f] === y[f] : String(x[f] ?? '').toLowerCase().replace(/\.$/, '') === String(y[f] ?? '').toLowerCase().replace(/\.$/, '')));

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ detail: DETAIL, data: [{ field: 'name', details: DETAIL }] }), { status, headers: { 'content-type': 'application/problem+json', ...headers } });

/** In-memory Spaceship DNS API behind an injected fetch. */
function server(opts: { zone?: Item[]; pageSize?: number; total?: number; respond?: (c: Call) => Response | undefined; before?: (c: Call) => Promise<void> | void } = {}) {
  const zone: Item[] = [...(opts.zone ?? [])];
  const calls: Call[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
      signal: init?.signal,
    };
    calls.push(c);
    await opts.before?.(c);
    const custom_ = opts.respond?.(c);
    if (custom_) return custom_;
    if (c.method === 'GET') {
      const u = new URL(c.url);
      const skip = Number(u.searchParams.get('skip'));
      const take = Math.min(Number(u.searchParams.get('take')), opts.pageSize ?? 100);
      return jsonRes({ items: zone.slice(skip, skip + take), total: opts.total ?? zone.length });
    }
    if (c.method === 'PUT') {
      for (const it of (c.body as { items: Item[] }).items) if (!zone.some((z) => sameRecord(z, it))) zone.push({ ...it, group: { type: 'custom' } });
      return new Response(null, { status: 204 });
    }
    if (c.method === 'DELETE') {
      for (const it of c.body as Item[]) {
        const i = zone.findIndex((z) => sameRecord(z, it));
        if (i >= 0) zone.splice(i, 1);
      }
      return new Response(null, { status: 204 });
    }
    return jsonRes({}, 405);
  });
  const writes = () => calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE');
  return { impl: impl as unknown as typeof fetch, calls, writes, zone };
}

const j = (podId: number, type: JournalRow['type'], name: string, value: string): JournalRow => ({ podId, type, name, value });
/** Rows without `writtenAt`, for comparing contents. */
const bare = (rows: JournalRow[]): JournalRow[] => rows.map(({ podId, type, name, value }) => ({ podId, type, name, value }));
const cname = (name: string, v = 'a.vercel.app'): RecordSet => ({ relativeName: name, type: 'CNAME', values: [v] });
const aSet = (name: string, ...v: string[]): RecordSet => ({ relativeName: name, type: 'A', values: v });
const sortRows = (rows: JournalRow[]) => [...rows].sort((x, y) => `${x.type}${x.name}${x.value}`.localeCompare(`${y.type}${y.name}${y.value}`));

// One fake clock for the journals and providers built here. Rows set up by journalWith are a minute old when the
// test acts, so the sync's re-assert grace (REASSERT_GRACE_MS) does not apply to them.
let now = Date.parse('2027-01-01T00:00:00Z');
const clock = () => new Date(now);
async function journalWith(rows: JournalRow[], journal: DnsJournal = new MemoryJournal({ clock })) {
  await journal.record(rows);
  now += 60_000;
  return journal;
}
const mk = (s: ReturnType<typeof server>, journal: DnsJournal, c: Partial<SpaceshipConfig> = {}) => new SpaceshipDnsProvider({ ...cfg, ...c }, journal, s.impl, { clock });

async function caught(p: Promise<unknown>): Promise<DnsError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DnsError);
    return e as DnsError;
  }
  throw new Error('expected a DnsError');
}

describe('SpaceshipDnsProvider', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
  });
  afterEach(() => vi.restoreAllMocks());

  describe('requests (acceptance 11)', () => {
    it('lists with take=500, skip, orderBy=name and sends the API key headers with an 8 s timeout signal', async () => {
      const s = server();
      await mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]);
      const get = s.calls[0];
      expect(get.method).toBe('GET');
      const u = new URL(get.url);
      expect(`${u.origin}${u.pathname}`).toBe(URL_);
      expect(u.searchParams.get('take')).toBe('500');
      expect(u.searchParams.get('skip')).toBe('0');
      expect(u.searchParams.get('orderBy')).toBe('name');
      for (const c of s.calls) {
        expect(c.headers['X-API-Key']).toBe(cfg.apiKey);
        expect(c.headers['X-API-Secret']).toBe(cfg.apiSecret);
        expect(c.signal).toBeInstanceOf(AbortSignal);
      }
    });

    it('PUT body is {items} with TTL 300 on every item, one item per value, and never sends force', async () => {
      const s = server();
      await mk(s, new MemoryJournal()).applyPod(7, 'alice', [
        aSet('alice', '203.0.113.10', '203.0.113.11'),
        { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com', '20 mx2.example.com'] },
        { relativeName: '_vercel.alice', type: 'TXT', values: ['Vc-Token=AbC'] },
      ]);
      const puts = s.calls.filter((c) => c.method === 'PUT');
      expect(puts).toHaveLength(1);
      expect(puts[0].url).toBe(URL_);
      expect(puts[0].headers['Content-Type']).toBe('application/json');
      const body = puts[0].body as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(['items']);
      expect(body.items).toEqual([
        { type: 'A', name: 'alice', address: '203.0.113.10', ttl: 300 },
        { type: 'A', name: 'alice', address: '203.0.113.11', ttl: 300 },
        { type: 'MX', name: 'alice', preference: 10, exchange: 'mail.example.com', ttl: 300 },
        { type: 'MX', name: 'alice', preference: 20, exchange: 'mx2.example.com', ttl: 300 },
        { type: 'TXT', name: '_vercel.alice', value: 'Vc-Token=AbC', ttl: 300 },
      ]);
    });

    it('DELETE body is a bare array of full records without ttl or group', async () => {
      const s = server({ zone: [CNAME('alice', 'a.vercel.app'), TXT('_old.alice', 'x'), MX('alice', 10, 'mail.example.com')] });
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_old.alice', 'x'), j(7, 'MX', 'alice', '10 mail.example.com')]);
      await mk(s, journal).deletePod(7);
      const dels = s.calls.filter((c) => c.method === 'DELETE');
      expect(dels).toHaveLength(1);
      expect(dels[0].url).toBe(URL_);
      expect(Array.isArray(dels[0].body)).toBe(true);
      expect(dels[0].body).toEqual([
        { type: 'CNAME', name: 'alice', cname: 'a.vercel.app' },
        { type: 'TXT', name: '_old.alice', value: 'x' },
        { type: 'MX', name: 'alice', preference: 10, exchange: 'mail.example.com' },
      ]);
    });

    it('exposes its configured domain (the sync drift plans against it)', () => {
      expect(new SpaceshipDnsProvider({ ...cfg, domain: 'example.dev' }, new MemoryJournal(), vi.fn()).domain).toBe('example.dev');
    });

    it('counts every HTTP call in requestCount, failures included', async () => {
      const s = server({ respond: (c) => (c.method === 'PUT' ? problem(500) : undefined) });
      const p = mk(s, new MemoryJournal());
      expect(p.requestCount).toBe(0);
      await expect(p.applyPod(7, 'alice', [cname('alice')])).rejects.toThrow(DnsError);
      expect(p.requestCount).toBe(2);
      await p.listManaged();
      expect(p.requestCount).toBe(3);
    });
  });

  describe('ownership (acceptance 1, 2)', () => {
    it('refuses a foreign record at a needed name with zero writes and no journal rows', async () => {
      const s = server({ zone: [A('alice', '203.0.113.5')] });
      const journal = new MemoryJournal();
      const e = await caught(mk(s, journal).applyPod(7, 'alice', [cname('alice')]));
      expect(e.message).toBe('Name is held by a record Podu does not manage');
      expect(e.retryable).toBe(false);
      expect(s.writes()).toHaveLength(0);
      expect(journal.rows).toEqual([]);
    });

    it('a set with one unjournaled value is foreign, even if the other value is ours', async () => {
      const s = server({ zone: [A('alice', '203.0.113.5'), A('alice', '203.0.113.6')] });
      const journal = await journalWith([j(7, 'A', 'alice', '203.0.113.5')]);
      const e = await caught(mk(s, journal).applyPod(7, 'alice', [aSet('alice', '203.0.113.5')]));
      expect(e.message).toBe('Name is held by a record Podu does not manage');
      expect(s.writes()).toHaveLength(0);
    });

    it('unknown types (CAA, ALIAS, SRV) and Spaceship-managed (product) groups at a needed name are foreign', async () => {
      for (const item of [
        { type: 'CAA', name: 'alice', flag: 0, tag: 'issue', value: 'ca.example', ...custom },
        { type: 'ALIAS', name: 'alice', aliasName: 'x.example.com', ...custom },
        { type: 'SRV', name: '_sip._tcp.alice', service: '_sip', protocol: '_tcp', priority: 1, weight: 1, port: 5060, target: 'x.example.com', ...custom },
        A('alice', '203.0.113.5', { group: { type: 'product' } }),
      ]) {
        const s = server({ zone: [item as Item] });
        const journal = await journalWith([j(7, 'A', 'alice', '203.0.113.5')]);
        const sets = item.type === 'SRV' ? [cname('alice'), { relativeName: '_sip._tcp.alice', type: 'TXT' as const, values: ['x'] }] : [cname('alice')];
        const e = await caught(mk(s, journal).applyPod(7, 'alice', sets));
        expect(e.message, item.type).toBe('Name is held by a record Podu does not manage');
        expect(s.writes()).toHaveLength(0);
      }
    });

    it('refuses a record journaled to another pod with zero writes', async () => {
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')] });
      const journal = await journalWith([j(8, 'CNAME', 'alice', 'a.vercel.app')]);
      const e = await caught(mk(s, journal).applyPod(7, 'alice', [cname('alice', 'b.vercel.app')]));
      expect(e).toMatchObject({ message: 'Name is held by another pod', retryable: false });
      expect(s.writes()).toHaveLength(0);
      expect(bare(await journal.all())).toEqual([j(8, 'CNAME', 'alice', 'a.vercel.app')]);
    });

    it('refuses a desired record journaled to another pod even when it is absent from the zone, before deleting stale records', async () => {
      const s = server({ zone: [CNAME('alice', 'old.vercel.app')] });
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'old.vercel.app'), j(8, 'TXT', '_v.alice', 'x')]);
      const e = await caught(mk(s, journal).applyPod(7, 'alice', [cname('alice'), { relativeName: '_v.alice', type: 'TXT', values: ['x'] }]));
      expect(e.message).toBe('Name is held by another pod');
      expect(s.writes()).toHaveLength(0);
    });

    it('rejects a set outside the pod scope before any call', async () => {
      const s = server();
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('bob')]));
      expect(e).toMatchObject({ message: 'Record outside pod scope', retryable: false });
      expect(s.calls).toHaveLength(0);
    });

    it('rejects malformed sets (empty values, two CNAME values, bad MX) before any call', async () => {
      const s = server();
      const p = mk(s, new MemoryJournal());
      for (const sets of [
        [aSet('alice')],
        [{ relativeName: 'alice', type: 'CNAME' as const, values: ['a.example.com', 'b.example.com'] }],
        [aSet('alice', '203.0.113.5'), { relativeName: 'alice', type: 'MX' as const, values: ['mail.example.com'] }],
      ]) await expect(p.applyPod(7, 'alice', sets)).rejects.toMatchObject({ message: 'Invalid record set', retryable: false });
      expect(s.calls).toHaveLength(0);
    });

    it('treats zone values with a trailing dot or upper case as the journaled record', async () => {
      const s = server({ zone: [{ ...CNAME('Alice', 'A.Vercel.App.') }, { ...MX('alice', 10, 'Mail.Example.com.') }] });
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'MX', 'alice', '10 mail.example.com')]);
      // The pod drops MX and swaps to A: both old records are ours and are deleted.
      await mk(s, journal).applyPod(7, 'alice', [aSet('alice', '203.0.113.10')]);
      const del = s.calls.find((c) => c.method === 'DELETE');
      expect(del?.body).toEqual([
        { type: 'CNAME', name: 'Alice', cname: 'A.Vercel.App.' },
        { type: 'MX', name: 'alice', preference: 10, exchange: 'Mail.Example.com.' },
      ]);
      expect(bare(await journal.all())).toEqual([j(7, 'A', 'alice', '203.0.113.10')]);
    });

    it('leaves foreign records at names the pod does not need untouched', async () => {
      const s = server({ zone: [TXT('_x.alice', 'hand-made'), A('@', '203.0.113.1'), CNAME('bob', 'b.vercel.app')] });
      const journal = await journalWith([j(8, 'CNAME', 'bob', 'b.vercel.app')]);
      await mk(s, journal).applyPod(7, 'alice', [cname('alice')]);
      expect(s.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
      expect(s.zone).toContainEqual(TXT('_x.alice', 'hand-made'));
    });
  });

  describe('protected names (acceptance 3)', () => {
    const names = ['@', 'www', '_dmarc', 'selector1._domainkey', 'autodiscover', '_dnsauth', '_acme-challenge'];

    it.each(names)('refuses applyPod for %s before any call, even when journaled', async (name) => {
      const s = server({ zone: [TXT(name, 'x')] });
      const journal = await journalWith([j(7, 'TXT', name, 'x')]);
      const e = await caught(mk(s, journal).applyPod(7, name, [{ relativeName: name, type: 'TXT', values: ['x'] }]));
      expect(e).toMatchObject({ message: 'Protected name', retryable: false });
      expect(s.calls).toHaveLength(0);
    });

    it('refuses a _domainkey name that is not <selector>._domainkey.<pod> before any call', async () => {
      for (const name of ['a.x._domainkey.alice', '_domainkey.alice', '_x._domainkey.alice']) {
        const s = server();
        const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [aSet('alice', '203.0.113.10'), { relativeName: name, type: 'TXT', values: ['p=k'] }]));
        expect(e.message, name).toBe('Protected name');
        expect(s.calls, name).toHaveLength(0);
      }
    });

    it('writes TXT on the pod name beside A, _dmarc.<pod> and <selector>._domainkey.<pod> (TXT and CNAME)', async () => {
      const s = server();
      await mk(s, new MemoryJournal()).applyPod(7, 'alice', [
        aSet('alice', '203.0.113.10'),
        { relativeName: 'alice', type: 'TXT', values: ['v=spf1 mx -all', 'google-site-verification=abc'] },
        { relativeName: '_dmarc.alice', type: 'TXT', values: ['v=DMARC1; p=none'] },
        { relativeName: 's1._domainkey.alice', type: 'TXT', values: ['v=DKIM1; k=rsa; p=AbC'] },
        { relativeName: 'tok1._domainkey.alice', type: 'CNAME', values: ['tok1.dkim.amazonses.com'] },
      ]);
      const put = s.calls.find((c) => c.method === 'PUT')?.body as { items: Item[] };
      expect(put.items.map((i) => `${i.type} ${i.name}`)).toEqual([
        'A alice', 'TXT alice', 'TXT alice', 'TXT _dmarc.alice', 'TXT s1._domainkey.alice', 'CNAME tok1._domainkey.alice',
      ]);
    });

    it('sends a 1000-character TXT value as one string, reads it back unchanged, and re-applies it without a DELETE', async () => {
      // Spaceship takes one string of up to 65535 characters (https://docs.spaceship.dev/, TxtResourceRecordCreateOrUpdateItem.value).
      const long = 'v=DKIM1; k=rsa; p=' + Array.from({ length: 982 }, (_, i) => 'AbCdEfGh+/'[i % 10]).join('');
      expect(long).toHaveLength(1000);
      const journal = new MemoryJournal({ clock });
      const s = server();
      const sets: RecordSet[] = [aSet('alice', '203.0.113.10'), { relativeName: 's1._domainkey.alice', type: 'TXT', values: [long] }];
      await mk(s, journal).applyPod(7, 'alice', sets);
      const put = s.calls.find((c) => c.method === 'PUT')?.body as { items: Item[] };
      expect(put.items.find((i) => i.type === 'TXT')).toEqual({ type: 'TXT', name: 's1._domainkey.alice', value: long, ttl: 300 });
      expect(await mk(s, journal).listManaged()).toContainEqual({ relativeName: 's1._domainkey.alice', type: 'TXT', values: [long], podId: 7 });
      const before = s.writes().length;
      await mk(s, journal).applyPod(7, 'alice', sets);
      expect(s.writes().slice(before).map((c) => c.method)).toEqual(['PUT']);
    });

    it('allows _acme-challenge.alice under a pod', async () => {
      const s = server();
      await mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice'), { relativeName: '_acme-challenge.alice', type: 'TXT', values: ['tok'] }]);
      expect(s.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    });

    it('deletePod refuses before any call when the pod journal holds a protected name', async () => {
      const s = server({ zone: [CNAME('www', 'site.example.com')] });
      const journal = await journalWith([j(7, 'CNAME', 'www', 'site.example.com')]);
      const e = await caught(mk(s, journal).deletePod(7));
      expect(e.message).toBe('Protected name');
      expect(s.calls).toHaveLength(0);
      expect(s.zone).toHaveLength(1);
    });
  });

  describe('journal (acceptance 4)', () => {
    it('records journal rows before the PUT and keeps them when the PUT fails; the next apply reuses them', async () => {
      const journal = new MemoryJournal();
      let rowsAtPut: JournalRow[] = [];
      let failPut = true;
      const s = server({
        before: async (c) => { if (c.method === 'PUT') rowsAtPut = bare(await journal.all()); },
        respond: (c) => (c.method === 'PUT' && failPut ? problem(503) : undefined),
      });
      const p = mk(s, journal);
      const e = await caught(p.applyPod(7, 'alice', [cname('alice')]));
      expect(e.retryable).toBe(true);
      expect(rowsAtPut).toEqual([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      failPut = false;
      await p.applyPod(7, 'alice', [cname('alice')]);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      expect(s.zone).toEqual([{ type: 'CNAME', name: 'alice', cname: 'a.vercel.app', ttl: 300, group: { type: 'custom' } }]);
    });

    it('deletePod removes journal rows only after the DELETE succeeds', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_v.alice', 'x')]);
      let rowsAtDelete: JournalRow[] = [];
      const s = server({ zone: [CNAME('alice', 'a.vercel.app'), TXT('_v.alice', 'x')], before: async (c) => { if (c.method === 'DELETE') rowsAtDelete = bare(await journal.all()); } });
      await mk(s, journal).deletePod(7);
      expect(rowsAtDelete).toHaveLength(2);
      expect(bare(await journal.all())).toEqual([]);
      expect(s.zone).toEqual([]);
    });

    it('a failed DELETE keeps the journal rows', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')], respond: (c) => (c.method === 'DELETE' ? problem(500) : undefined) });
      await expect(mk(s, journal).deletePod(7)).rejects.toMatchObject({ retryable: true });
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
    });

    it('deletePod with journal rows but none of them listed deletes nothing and clears nothing', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_v.alice', 'x'), j(8, 'CNAME', 'bob', 'b.vercel.app')]);
      const s = server({ zone: [CNAME('bob', 'b.vercel.app')] });
      await mk(s, journal).deletePod(7);
      expect(s.writes()).toHaveLength(0);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_v.alice', 'x'), j(8, 'CNAME', 'bob', 'b.vercel.app')]));
    });

    it('deletePod clears only the rows whose records it deleted; absent rows stay for the sync', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_v.alice', 'x')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')] });
      await mk(s, journal).deletePod(7);
      expect(s.writes()[0].body).toEqual([{ type: 'CNAME', name: 'alice', cname: 'a.vercel.app' }]);
      expect(bare(await journal.all())).toEqual([j(7, 'TXT', '_v.alice', 'x')]);
    });

    it('deletePod removes a delegated pod’s NS records', async () => {
      const journal = await journalWith([j(7, 'NS', 'alice', 'ns1.example.net'), j(7, 'NS', 'alice', 'ns2.example.net')]);
      const s = server({ zone: [NS('alice', 'ns1.example.net'), NS('alice', 'ns2.example.net'), NS('@', 'ns.spaceship.example')] });
      await mk(s, journal).deletePod(7);
      expect(s.writes()[0].body).toEqual([{ type: 'NS', name: 'alice', nameserver: 'ns1.example.net' }, { type: 'NS', name: 'alice', nameserver: 'ns2.example.net' }]);
      expect(s.zone).toEqual([NS('@', 'ns.spaceship.example')]);
      expect(bare(await journal.all())).toEqual([]);
    });

    it('deletePod never touches other pods or foreign records', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(8, 'CNAME', 'bob', 'b.vercel.app')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app'), TXT('_x.alice', 'hand-made'), CNAME('bob', 'b.vercel.app')] });
      await mk(s, journal).deletePod(7);
      expect(s.zone).toEqual([TXT('_x.alice', 'hand-made'), CNAME('bob', 'b.vercel.app')]);
    });

    it('apply never clears rows of records it did not delete (absent from the listing is not proof)', async () => {
      const journal = await journalWith([j(7, 'TXT', '_old.alice', 'x'), j(8, 'TXT', '_old.bob', 'y')]);
      const s = server();
      await mk(s, journal).applyPod(7, 'alice', [cname('alice')]);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_old.alice', 'x'), j(8, 'TXT', '_old.bob', 'y')]));
      expect(s.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    });

    it('apply clears the deleted rows once the DELETE succeeds, even if the PUT then fails', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.example.com')]);
      const s = server({ zone: [CNAME('alice', 'a.example.com')], respond: (c) => (c.method === 'PUT' ? problem(503) : undefined) });
      await expect(mk(s, journal).applyPod(7, 'alice', [cname('alice', 'b.example.com')])).rejects.toMatchObject({ retryable: true });
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'b.example.com')]);
    });

    it('a failed DELETE in apply keeps every row and sends no PUT', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.example.com')]);
      const s = server({ zone: [CNAME('alice', 'a.example.com')], respond: (c) => (c.method === 'DELETE' ? problem(500) : undefined) });
      await expect(mk(s, journal).applyPod(7, 'alice', [cname('alice', 'b.example.com')])).rejects.toMatchObject({ retryable: true });
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'a.example.com')]);
      expect(s.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    });

    it('round trip with the database journal (PGlite)', async () => {
      const journal = new DbJournal(await createTestDb());
      const s = server();
      const p = mk(s, journal);
      await p.applyPod(7, 'alice', [cname('alice'), { relativeName: '_vercel.alice', type: 'TXT', values: ['Tok'] }]);
      expect(sortRows(bare(await journal.forPod(7)))).toEqual(sortRows([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_vercel.alice', 'Tok')]));
      await p.applyPod(7, 'alice', [cname('alice', 'b.vercel.app')]);
      expect(bare(await journal.forPod(7))).toEqual([j(7, 'CNAME', 'alice', 'b.vercel.app')]);
      expect(await p.listManaged()).toEqual([{ relativeName: 'alice', type: 'CNAME', values: ['b.vercel.app'], podId: 7 }]);
      await p.deletePod(7);
      expect(bare(await journal.all())).toEqual([]);
      expect(s.zone).toEqual([]);
    });
  });

  describe('errors (acceptance 5)', () => {
    const statuses: [number, boolean][] = [[429, true], [500, true], [503, true], [400, false], [404, false], [422, false], [401, true], [403, true]];

    it.each(statuses)('status %i → retryable %s, message without detail, key or values', async (status, retryable) => {
      const s = server({ respond: () => problem(status, status === 429 ? { 'X-RateLimit-Reset': '1700000000' } : {}) });
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(e.retryable).toBe(retryable);
      expect(e.message).toBe(`Spaceship DNS GET records failed with status ${status}`);
      for (const text of [e.message, ...logs]) {
        expect(text).not.toContain('DETAIL-ECHO');
        expect(text).not.toContain(cfg.apiKey);
        expect(text).not.toContain(cfg.apiSecret);
        expect(text).not.toContain('a.vercel.app');
      }
    });

    it.each([401, 403])('status %i logs exactly one credentials line', async (status) => {
      const s = server({ respond: () => problem(status) });
      await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(logs).toEqual(['Spaceship credentials rejected: check the API key']);
    });

    it('429 logs the rate-limit reset when present', async () => {
      const s = server({ respond: () => problem(429, { 'X-RateLimit-Reset': '1700000000' }) });
      await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(logs).toEqual(['Spaceship DNS rate limit reached; resets at 1700000000']);
    });

    it('a PUT failure names the method and status only', async () => {
      const s = server({ respond: (c) => (c.method === 'PUT' ? problem(422) : undefined) });
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(e).toMatchObject({ message: 'Spaceship DNS PUT records failed with status 422', retryable: false });
    });

    it('a network error or timeout is retryable', async () => {
      for (const err of [new TypeError('fetch failed: connect to 203.0.113.1'), new DOMException('The operation timed out.', 'TimeoutError')]) {
        const impl = vi.fn(async () => { throw err; }) as unknown as typeof fetch;
        const p = new SpaceshipDnsProvider(cfg, new MemoryJournal(), impl);
        const e = await caught(p.applyPod(7, 'alice', [cname('alice')]));
        expect(e).toMatchObject({ message: 'Spaceship DNS GET records failed: network error', retryable: true });
      }
    });

    it('an unreadable or malformed listing is retryable and writes nothing', async () => {
      for (const body of ['not json', JSON.stringify({ items: 'x', total: 1 }), JSON.stringify({ items: [] })]) {
        const s = server({ respond: (c) => (c.method === 'GET' ? new Response(body, { status: 200 }) : undefined) });
        const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
        expect(e.retryable).toBe(true);
        expect(s.writes()).toHaveLength(0);
      }
    });
  });

  describe('pagination (acceptance 6)', () => {
    const many = (n: number, prefix = 'p') => Array.from({ length: n }, (_, i) => CNAME(`${prefix}${String(i).padStart(3, '0')}`, 'x.example.com'));

    it('reads 3 pages (total 230 in pages of 100/100/30), advancing skip by the items returned', async () => {
      const zone = [...many(229), A('alice', '203.0.113.5')];
      const s = server({ zone, pageSize: 100 });
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      // The foreign A is on the last page, so it was read.
      expect(e.message).toBe('Name is held by a record Podu does not manage');
      const skips = s.calls.filter((c) => c.method === 'GET').map((c) => new URL(c.url).searchParams.get('skip'));
      expect(skips).toEqual(['0', '100', '200']);
    });

    it('a page smaller than take still advances by its own length', async () => {
      const s = server({ zone: many(7), pageSize: 3 });
      await mk(s, new MemoryJournal()).listManaged();
      expect(s.calls.map((c) => new URL(c.url).searchParams.get('skip'))).toEqual(['0', '3', '6']);
    });

    it('an empty page before total is reached is a changed zone: retryable, no writes', async () => {
      const s = server({ zone: many(5), pageSize: 100, total: 300 });
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(e).toMatchObject({ message: 'Zone changed while listing; try again', retryable: true });
      expect(s.calls.map((c) => new URL(c.url).searchParams.get('skip'))).toEqual(['0', '5']);
      expect(s.writes()).toHaveLength(0);
    });

    it('summed items that differ from the final total are a changed zone', async () => {
      const page = [A('a1', '203.0.113.1'), A('a2', '203.0.113.2'), A('a3', '203.0.113.3')];
      const s = server({ respond: (c) => (c.method === 'GET' ? jsonRes({ items: page, total: 5 }) : undefined) });
      const e = await caught(mk(s, new MemoryJournal()).listManaged());
      expect(e).toMatchObject({ message: 'Zone changed while listing; try again', retryable: true });
      expect(s.calls).toHaveLength(2);
    });

    // a concurrent delete between pages shifts the offsets, so a live record is never listed.
    const shiftedZone = () => {
      const zone = [
        ...Array.from({ length: 100 }, (_, i) => A(`a${String(i).padStart(3, '0')}`, '203.0.113.1')),
        CNAME('zed', 'old.vercel.app'),
        ...Array.from({ length: 30 }, (_, i) => A(`zz${i}`, '203.0.113.2')),
      ];
      let fired = false;
      const holder: { s?: ReturnType<typeof server> } = {};
      holder.s = server({
        zone,
        pageSize: 100,
        before: (c) => {
          if (c.method === 'GET' && new URL(c.url).searchParams.get('skip') === '100' && !fired) {
            fired = true;
            holder.s!.zone.splice(0, 1);
          }
        },
      });
      return holder.s;
    };

    it('deletePod never clears the journal row of a record that is still live (offsets shifted mid-listing)', async () => {
      const s = shiftedZone();
      const journal = await journalWith([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
      const e = await caught(mk(s, journal).deletePod(7));
      expect(e).toMatchObject({ message: 'Zone changed while listing; try again', retryable: true });
      expect(s.zone.some((z) => z.name === 'zed')).toBe(true);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
      expect(s.writes()).toHaveLength(0);
    });

    it('applyPod refuses to plan from a shifted listing and writes nothing', async () => {
      const s = shiftedZone();
      const journal = await journalWith([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
      const e = await caught(mk(s, journal).applyPod(7, 'zed', [cname('zed', 'new.vercel.app')]));
      expect(e.message).toBe('Zone changed while listing; try again');
      expect(s.writes()).toHaveLength(0);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'zed', 'old.vercel.app')]);
    });

    it('gives up after 100 pages with a non-retryable error and writes nothing', async () => {
      const s = server({ zone: many(150), pageSize: 1 });
      const e = await caught(mk(s, new MemoryJournal()).applyPod(7, 'alice', [cname('alice')]));
      expect(e).toMatchObject({ message: 'Spaceship DNS GET records returned too many pages', retryable: false });
      expect(s.calls).toHaveLength(100);
      expect(s.writes()).toHaveLength(0);
    });
  });

  describe('changes (acceptance 7, 8)', () => {
    it('CNAME swap: DELETE the old CNAME before the PUT of the new one', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.example.com')]);
      const s = server({ zone: [CNAME('alice', 'a.example.com')] });
      await mk(s, journal).applyPod(7, 'alice', [cname('alice', 'b.example.com')]);
      expect(s.writes().map((c) => c.method)).toEqual(['DELETE', 'PUT']);
      expect(s.writes()[0].body).toEqual([{ type: 'CNAME', name: 'alice', cname: 'a.example.com' }]);
      expect((s.writes()[1].body as { items: unknown[] }).items).toEqual([{ type: 'CNAME', name: 'alice', cname: 'b.example.com', ttl: 300 }]);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'b.example.com')]);
    });

    it('A → CNAME deletes the A records first', async () => {
      const journal = await journalWith([j(7, 'A', 'alice', '203.0.113.10'), j(7, 'A', 'alice', '203.0.113.11')]);
      const s = server({ zone: [A('alice', '203.0.113.10'), A('alice', '203.0.113.11')] });
      await mk(s, journal).applyPod(7, 'alice', [cname('alice')]);
      expect(s.writes().map((c) => c.method)).toEqual(['DELETE', 'PUT']);
      expect(s.writes()[0].body).toEqual([{ type: 'A', name: 'alice', address: '203.0.113.10' }, { type: 'A', name: 'alice', address: '203.0.113.11' }]);
    });

    it('changing one of two A values deletes only the stale value', async () => {
      const journal = await journalWith([j(7, 'A', 'alice', '203.0.113.10'), j(7, 'A', 'alice', '203.0.113.11')]);
      const s = server({ zone: [A('alice', '203.0.113.10'), A('alice', '203.0.113.11')] });
      await mk(s, journal).applyPod(7, 'alice', [aSet('alice', '203.0.113.10', '203.0.113.12')]);
      expect(s.writes()[0].body).toEqual([{ type: 'A', name: 'alice', address: '203.0.113.11' }]);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([j(7, 'A', 'alice', '203.0.113.10'), j(7, 'A', 'alice', '203.0.113.12')]));
    });

    it('re-applying the same records sends no DELETE and one PUT', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')] });
      await mk(s, journal).applyPod(7, 'alice', [cname('alice')]);
      expect(s.writes().map((c) => c.method)).toEqual(['PUT']);
    });

    it('NS delegation writes NS at alice and deletes the old CNAME and TXT first', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app'), j(7, 'TXT', '_vercel.alice', 'tok')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app'), TXT('_vercel.alice', 'tok')] });
      await mk(s, journal).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'NS', values: ['ns1.example.net', 'ns2.example.net'] }]);
      expect(s.writes().map((c) => c.method)).toEqual(['DELETE', 'PUT']);
      expect(s.writes()[0].body).toEqual([{ type: 'CNAME', name: 'alice', cname: 'a.vercel.app' }, { type: 'TXT', name: '_vercel.alice', value: 'tok' }]);
      expect((s.writes()[1].body as { items: unknown[] }).items).toEqual([
        { type: 'NS', name: 'alice', nameserver: 'ns1.example.net', ttl: 300 },
        { type: 'NS', name: 'alice', nameserver: 'ns2.example.net', ttl: 300 },
      ]);
      expect(s.zone.map((z) => z.type)).toEqual(['NS', 'NS']);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([j(7, 'NS', 'alice', 'ns1.example.net'), j(7, 'NS', 'alice', 'ns2.example.net')]));
    });

    it('applying an empty list deletes the pod’s in-scope records and sends no PUT', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')] });
      await mk(s, journal).applyPod(7, 'alice', []);
      expect(s.writes().map((c) => c.method)).toEqual(['DELETE']);
      expect(bare(await journal.all())).toEqual([]);
    });
  });

  describe('dry run (acceptance 10)', () => {
    it('logs the planned calls, writes nothing, records no journal rows and throws the retryable dry-run error', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'old.example.com'), j(7, 'TXT', '_gone.alice', 'z')]);
      const s = server({ zone: [CNAME('alice', 'old.example.com')] });
      const e = await caught(mk(s, journal, { dryRun: true }).applyPod(7, 'alice', [aSet('alice', '203.0.113.10'), { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'] }]));
      expect(e).toMatchObject({ message: 'DNS dry run: not applied', retryable: true });
      expect(s.writes()).toHaveLength(0);
      expect(s.calls.map((c) => c.method)).toEqual(['GET']);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([j(7, 'CNAME', 'alice', 'old.example.com'), j(7, 'TXT', '_gone.alice', 'z')]));
      expect(logs).toEqual([
        '[dns dry-run] DELETE CNAME alice old.example.com',
        '[dns dry-run] PUT A alice 203.0.113.10',
        '[dns dry-run] PUT MX alice 10 mail.example.com',
      ]);
    });

    it('deletePod in dry run logs, deletes nothing and keeps the journal', async () => {
      const journal = await journalWith([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      const s = server({ zone: [CNAME('alice', 'a.vercel.app')] });
      await expect(mk(s, journal, { dryRun: true }).deletePod(7)).rejects.toThrow('DNS dry run: not applied');
      expect(s.writes()).toHaveLength(0);
      expect(bare(await journal.all())).toEqual([j(7, 'CNAME', 'alice', 'a.vercel.app')]);
      expect(logs).toEqual(['[dns dry-run] DELETE CNAME alice a.vercel.app']);
    });

    it('deletePod in dry run with nothing in the zone does not throw', async () => {
      const s = server();
      await mk(s, new MemoryJournal(), { dryRun: true }).deletePod(7);
      expect(s.writes()).toHaveLength(0);
    });

    it('refusals still apply in dry run', async () => {
      const s = server({ zone: [A('alice', '203.0.113.5')] });
      await expect(mk(s, new MemoryJournal(), { dryRun: true }).applyPod(7, 'alice', [cname('alice')])).rejects.toThrow('does not manage');
    });
  });

  describe('sync support (listZone, applySyncPlan)', () => {
    it('listZone returns canonical zone records with the system flag', async () => {
      const s = server({ zone: [CNAME('Alice', 'A.Vercel.App.'), MX('alice', 10, 'Mail.Example.com.'), A('@', '203.0.113.1', { group: { type: 'product' } }), TXT('_v.alice', 'Keep')] });
      expect(await mk(s, new MemoryJournal()).listZone()).toEqual([
        { type: 'CNAME', name: 'alice', value: 'a.vercel.app', system: false },
        { type: 'MX', name: 'alice', value: '10 mail.example.com', system: false },
        { type: 'A', name: '@', value: '203.0.113.1', system: true },
        { type: 'TXT', name: '_v.alice', value: 'Keep', system: false },
      ]);
      expect(s.calls.map((c) => c.method)).toEqual(['GET']);
    });

    it('re-lists once, deletes only rows still listed and still journaled to the same pod (exact listed item), then clears them', async () => {
      const journal = await journalWith([
        j(9, 'CNAME', 'gone', 'g.vercel.app'), j(10, 'CNAME', 'moved', 'm.vercel.app'), j(9, 'CNAME', 'vanished', 'v.vercel.app'),
        j(9, 'A', 'absent', '203.0.113.9'), j(1, 'TXT', '_back.alice', 'x'), j(10, 'A', 'reused', '203.0.113.8'),
      ]);
      const s = server({ zone: [CNAME('Gone', 'G.Vercel.App.'), CNAME('moved', 'm.vercel.app'), TXT('_back.alice', 'x'), TXT('_x.alice', 'hand-made')] });
      const result = await mk(s, journal).applySyncPlan({
        deletes: [j(9, 'CNAME', 'gone', 'g.vercel.app'), j(9, 'CNAME', 'moved', 'm.vercel.app'), j(9, 'CNAME', 'vanished', 'v.vercel.app'), j(9, 'TXT', '_x.alice', 'hand-made')],
        dropJournal: [j(9, 'A', 'absent', '203.0.113.9'), j(1, 'TXT', '_back.alice', 'x'), j(9, 'A', 'reused', '203.0.113.8')],
      });
      expect(result).toEqual({ deleted: 1, dropped: 1 });
      expect(s.calls.map((c) => c.method)).toEqual(['GET', 'DELETE']);
      expect(s.writes()[0].body).toEqual([{ type: 'CNAME', name: 'Gone', cname: 'G.Vercel.App.' }]);
      expect(sortRows(bare(await journal.all()))).toEqual(sortRows([
        j(10, 'CNAME', 'moved', 'm.vercel.app'), j(9, 'CNAME', 'vanished', 'v.vercel.app'), j(1, 'TXT', '_back.alice', 'x'), j(10, 'A', 'reused', '203.0.113.8'),
      ]));
      expect(s.zone).toEqual([CNAME('moved', 'm.vercel.app'), TXT('_back.alice', 'x'), TXT('_x.alice', 'hand-made')]);
    });

    it('drops only journal rows still absent in the second listing, with no write call', async () => {
      const journal = await journalWith([j(9, 'A', 'absent', '203.0.113.9')]);
      const s = server({ zone: [A('other', '203.0.113.1')] });
      expect(await mk(s, journal).applySyncPlan({ deletes: [], dropJournal: [j(9, 'A', 'absent', '203.0.113.9')] })).toEqual({ deleted: 0, dropped: 1 });
      expect(s.calls.map((c) => c.method)).toEqual(['GET']);
      expect(bare(await journal.all())).toEqual([]);
    });

    it('an empty plan or a capped plan makes no call', async () => {
      const s = server();
      const p = mk(s, new MemoryJournal());
      expect(await p.applySyncPlan({ deletes: [], dropJournal: [] })).toEqual({ deleted: 0, dropped: 0 });
      expect(await p.applySyncPlan({ deletes: [j(9, 'CNAME', 'gone', 'g.vercel.app')], dropJournal: [], capped: true })).toEqual({ deleted: 0, dropped: 0 });
      expect(s.calls).toHaveLength(0);
    });

    it('refuses a plan over the cap before any call', async () => {
      const s = server();
      const deletes = Array.from({ length: 21 }, (_, i) => j(9, 'CNAME', `gone${i}`, 'g.vercel.app'));
      await expect(mk(s, new MemoryJournal()).applySyncPlan({ deletes, dropJournal: [] })).rejects.toMatchObject({ retryable: false });
      expect(s.calls).toHaveLength(0);
    });

    it('refuses a protected name before any call, even when journaled', async () => {
      const journal = await journalWith([j(9, 'CNAME', 'www', 'site.example.com')]);
      const s = server({ zone: [CNAME('www', 'site.example.com')] });
      await expect(mk(s, journal).applySyncPlan({ deletes: [j(9, 'CNAME', 'www', 'site.example.com')], dropJournal: [] })).rejects.toThrow('Protected name');
      expect(s.calls).toHaveLength(0);
      expect(await journal.all()).toHaveLength(1);
    });

    it('a failed DELETE clears nothing and drops nothing', async () => {
      const journal = await journalWith([j(9, 'CNAME', 'gone', 'g.vercel.app'), j(9, 'A', 'absent', '203.0.113.9')]);
      const s = server({ zone: [CNAME('gone', 'g.vercel.app')], respond: (c) => (c.method === 'DELETE' ? problem(503) : undefined) });
      await expect(mk(s, journal).applySyncPlan({ deletes: [j(9, 'CNAME', 'gone', 'g.vercel.app')], dropJournal: [j(9, 'A', 'absent', '203.0.113.9')] })).rejects.toMatchObject({ retryable: true });
      expect(await journal.all()).toHaveLength(2);
    });

    it('dry run logs the planned calls, deletes and clears nothing', async () => {
      const journal = await journalWith([j(9, 'CNAME', 'gone', 'g.vercel.app'), j(9, 'A', 'absent', '203.0.113.9')]);
      const s = server({ zone: [CNAME('gone', 'g.vercel.app')] });
      const result = await mk(s, journal, { dryRun: true }).applySyncPlan({ deletes: [j(9, 'CNAME', 'gone', 'g.vercel.app')], dropJournal: [j(9, 'A', 'absent', '203.0.113.9')] });
      expect(result).toEqual({ deleted: 0, dropped: 0 });
      expect(s.calls.map((c) => c.method)).toEqual(['GET']);
      expect(await journal.all()).toHaveLength(2);
      expect(logs).toEqual(['[dns dry-run] DELETE CNAME gone g.vercel.app', '[dns dry-run] DROP JOURNAL A absent 203.0.113.9']);
    });
  });

  describe('listManaged', () => {
    it('returns journaled zone records grouped into sets with their pod id; foreign records are left out', async () => {
      const journal = await journalWith([j(7, 'A', 'alice', '203.0.113.10'), j(7, 'A', 'alice', '203.0.113.11'), j(8, 'CNAME', 'bob', 'b.vercel.app'), j(9, 'CNAME', 'gone', 'g.vercel.app')]);
      const s = server({ zone: [A('alice', '203.0.113.10'), A('Alice', '203.0.113.11.'), CNAME('bob', 'b.vercel.app'), TXT('_x.alice', 'hand-made'), A('@', '203.0.113.1')] });
      expect(await mk(s, journal).listManaged()).toEqual([
        { relativeName: 'alice', type: 'A', values: ['203.0.113.10', '203.0.113.11'], podId: 7 },
        { relativeName: 'bob', type: 'CNAME', values: ['b.vercel.app'], podId: 8 },
      ]);
    });
  });
});

describe('spaceshipConfigFromEnv', () => {
  const keys = ['SPACESHIP_API_KEY', 'SPACESHIP_API_SECRET', 'SPACESHIP_DOMAIN', 'SPACESHIP_API_BASE', 'DNS_DRY_RUN'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => keys.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; }));
  afterEach(() => keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

  it('names missing variables only, never values', () => {
    process.env.SPACESHIP_API_SECRET = 'TOP-SECRET-VALUE';
    let msg = '';
    try { spaceshipConfigFromEnv(); } catch (e) { msg = (e as Error).message; }
    expect(msg).toBe('Missing environment variables: SPACESHIP_API_KEY');
  });

  it('defaults the domain and base URL; dryRun only for DNS_DRY_RUN=1', () => {
    Object.assign(process.env, { SPACESHIP_API_KEY: 'k', SPACESHIP_API_SECRET: 's' });
    expect(spaceshipConfigFromEnv()).toEqual({ apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.dev/api/v1', dryRun: false });
    Object.assign(process.env, { SPACESHIP_DOMAIN: 'example.org', SPACESHIP_API_BASE: 'https://spaceship.test/api/v1/', DNS_DRY_RUN: '1' });
    expect(spaceshipConfigFromEnv()).toEqual({ apiKey: 'k', apiSecret: 's', domain: 'example.org', baseUrl: 'https://spaceship.test/api/v1', dryRun: true });
  });

  it('refuses a non-https API base, naming the variable', () => {
    Object.assign(process.env, { SPACESHIP_API_KEY: 'k', SPACESHIP_API_SECRET: 's', SPACESHIP_API_BASE: 'http://spaceship.test/api/v1' });
    expect(() => spaceshipConfigFromEnv()).toThrow('SPACESHIP_API_BASE must be an https URL');
  });
});
