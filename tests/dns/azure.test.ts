import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AzureDnsProvider, azureConfigFromEnv, type AzureConfig } from '@/lib/dns/azure';
import { DnsError } from '@/lib/dns/types';

const cfg: AzureConfig = {
  tenantId: 'tenant-1',
  clientId: 'client-1',
  clientSecret: 'SUPER-SECRET',
  subscriptionId: 'sub-1',
  resourceGroup: 'rg-1',
  zone: 'podu.dev',
  dryRun: false,
};
const BASE = 'https://management.azure.com/subscriptions/sub-1/resourceGroups/rg-1/providers/Microsoft.Network/dnsZones/podu.dev';
const TOKEN_URL = 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token';
const API = 'api-version=2018-05-01';

type Rs = { name: string; type: string; etag?: string; properties: { metadata?: Record<string, string> } };
const rs = (name: string, type: string, podId?: string | null, managed = 'podu'): Rs => ({
  name,
  type: `Microsoft.Network/dnszones/${type}`,
  etag: `etag-${name}-${type}`,
  properties: { metadata: podId === null ? undefined : { 'managed-by': managed, ...(podId === undefined ? {} : { 'pod-id': podId }) } },
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Call = { method: string; url: string; body?: string; headers: Record<string, string> };
function mock(opts: { pages?: Record<string, unknown>[]; expiresIn?: number; respond?: (c: Call) => Response | undefined } = {}) {
  const calls: Call[] = [];
  let tokens = 0;
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? String(init.body) : undefined, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(c);
    const custom = opts.respond?.(c);
    if (custom) return custom;
    if (c.url === TOKEN_URL) return json({ access_token: `tok-${++tokens}`, expires_in: opts.expiresIn ?? 3599 });
    if (c.method === 'GET') {
      const pages = opts.pages ?? [{ value: [] }];
      const i = c.url.includes('page=2') ? 1 : 0;
      return json(pages[i] ?? { value: [] });
    }
    return json({}, c.method === 'DELETE' ? 200 : 201);
  });
  const writes = () => calls.filter((c) => c.method === 'PUT' || c.method === 'DELETE');
  return { impl: impl as unknown as typeof fetch, calls, writes, impl_: impl };
}
const cname = (n: string, v = 'a.vercel.app') => ({ relativeName: n, type: 'CNAME' as const, values: [v] });
const mk = (m: ReturnType<typeof mock>, c: Partial<AzureConfig> = {}) => new AzureDnsProvider({ ...cfg, ...c }, m.impl);

describe('AzureDnsProvider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('refuses a protected name before any network call, even when tagged', async () => {
    const m = mock({ pages: [{ value: [rs('www', 'CNAME', '7')] }] });
    const p = mk(m);
    await expect(p.applyPod(7, 'www', [cname('www')])).rejects.toMatchObject({ message: 'Protected name', retryable: false });
    await expect(p.applyPod(7, 'alice', [cname('alice'), { relativeName: 'a.x._domainkey.alice', type: 'TXT', values: ['k'] }])).rejects.toThrow('Protected name');
    await expect(p.applyPod(7, '_vercel', [{ relativeName: '_vercel', type: 'TXT', values: ['vc-domain-verify=alice.podu.dev,abc'] }])).rejects.toThrow('Protected name');
    expect(m.calls).toHaveLength(0);
    await expect(p.deletePod(7)).rejects.toThrow('Protected name');
    expect(m.writes()).toHaveLength(0);
  });

  it('requests a client-credentials token and caches it across calls', async () => {
    const m = mock();
    const p = mk(m);
    await p.applyPod(7, 'alice', [cname('alice')]);
    await p.applyPod(7, 'alice', [cname('alice')]);
    const tokenCalls = m.calls.filter((c) => c.url === TOKEN_URL);
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].method).toBe('POST');
    const form = new URLSearchParams(tokenCalls[0].body);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toBe('https://management.azure.com/.default');
    expect(form.get('client_id')).toBe('client-1');
    expect(form.get('client_secret')).toBe('SUPER-SECRET');
    const auth = (m.impl_.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(auth.Authorization).toBe('Bearer tok-1');
  });

  it('fetches a new token once within 5 minutes of expiry', async () => {
    const m = mock({ expiresIn: 3600 });
    const p = mk(m);
    await p.applyPod(7, 'alice', [cname('alice')]);
    vi.setSystemTime(Date.now() + (3600 - 301) * 1000);
    await p.applyPod(7, 'alice', [cname('alice')]);
    expect(m.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2000);
    await p.applyPod(7, 'alice', [cname('alice')]);
    expect(m.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  it('PUTs a CNAME with TTL 300 and the managed metadata', async () => {
    const m = mock();
    await mk(m).applyPod(7, 'alice', [cname('alice')]);
    const [put] = m.writes();
    expect(put.method).toBe('PUT');
    expect(put.url).toBe(`${BASE}/CNAME/alice?${API}`);
    expect(JSON.parse(put.body!)).toEqual({
      properties: { TTL: 300, metadata: { 'managed-by': 'podu', 'pod-id': '7' }, CNAMERecord: { cname: 'a.vercel.app' } },
    });
  });

  it('builds bodies for A, MX, TXT and NS', async () => {
    const m = mock();
    await mk(m).applyPod(7, 'alice', [
      { relativeName: 'alice', type: 'A', values: ['203.0.113.1', '203.0.113.2'] },
      { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com', '20 backup.example.com'] },
      { relativeName: '_gh.alice', type: 'TXT', values: ['v1', 'v2'] },
    ]);
    const body = (t: string, n: string) => JSON.parse(m.writes().find((w) => w.url.includes(`/${t}/${n}?`))!.body!).properties;
    expect(body('A', 'alice').ARecords).toEqual([{ ipv4Address: '203.0.113.1' }, { ipv4Address: '203.0.113.2' }]);
    expect(body('MX', 'alice')).toEqual({
      TTL: 300,
      metadata: { 'managed-by': 'podu', 'pod-id': '7' },
      MXRecords: [{ preference: 10, exchange: 'mail.example.com' }, { preference: 20, exchange: 'backup.example.com' }],
    });
    expect(body('TXT', '_gh.alice').TXTRecords).toEqual([{ value: ['v1'] }, { value: ['v2'] }]);
    const m2 = mock();
    await mk(m2).applyPod(8, 'bob', [{ relativeName: 'bob', type: 'NS', values: ['ns1.x.com', 'ns2.x.com'] }]);
    expect(JSON.parse(m2.writes()[0].body!).properties.NSRecords).toEqual([{ nsdname: 'ns1.x.com' }, { nsdname: 'ns2.x.com' }]);
  });

  it('refuses a malformed MX value before any write', async () => {
    for (const v of ['mail.example.com', '10', '70000 mail.example.com', '-1 mail.example.com', '10  mail.example.com']) {
      const m = mock();
      await expect(mk(m).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'MX', values: [v] }])).rejects.toMatchObject({ message: 'Invalid record set', retryable: false });
      expect(m.writes()).toEqual([]);
    }
  });

  it('never creates AAAA: an AAAA set is an unsupported type', async () => {
    const m = mock();
    await expect(mk(m).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'AAAA', values: ['2001:db8::1'] } as never])).rejects.toBeInstanceOf(DnsError);
    expect(m.writes()).toEqual([]);
  });

  it('sends a TXT value longer than 255 characters as consecutive strings of at most 255, and reads it back joined', async () => {
    // Azure REST takes each TXT string separately, 255 characters at most:
    // https://learn.microsoft.com/en-us/azure/dns/dns-zones-records
    const long = Array.from({ length: 600 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const m = mock();
    await mk(m).applyPod(7, 'alice', [
      { relativeName: 'alice', type: 'A', values: ['203.0.113.1'] },
      { relativeName: 'alice', type: 'TXT', values: [long, 'short'] },
      { relativeName: 's1._domainkey.alice', type: 'TXT', values: ['a'.repeat(255)] },
    ]);
    const body = (t: string, n: string) => JSON.parse(m.writes().find((w) => w.url.includes(`/${t}/${n}?`))!.body!).properties;
    const at = body('TXT', 'alice').TXTRecords as { value: string[] }[];
    expect(at).toHaveLength(2);
    expect(at[0].value.map((x) => x.length)).toEqual([255, 255, 90]);
    expect(at[0].value.join('')).toBe(long);
    expect(at[1]).toEqual({ value: ['short'] });
    expect(body('TXT', 's1._domainkey.alice').TXTRecords).toEqual([{ value: ['a'.repeat(255)] }]);

    const listed = { ...rs('alice', 'TXT', '7'), properties: { metadata: { 'managed-by': 'podu', 'pod-id': '7' }, TXTRecords: at } };
    const m2 = mock({ pages: [{ value: [listed] }] });
    expect(await mk(m2).listManaged()).toEqual([{ relativeName: 'alice', type: 'TXT', values: [long, 'short'], podId: 7 }]);
  });

  it('writes a pod DKIM CNAME and _dmarc TXT under the pod', async () => {
    const m = mock();
    await mk(m).applyPod(7, 'alice', [
      { relativeName: 'alice', type: 'A', values: ['203.0.113.1'] },
      { relativeName: 'tok1._domainkey.alice', type: 'CNAME', values: ['tok1.dkim.amazonses.com'] },
      { relativeName: '_dmarc.alice', type: 'TXT', values: ['v=DMARC1; p=none'] },
    ]);
    expect(m.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual(['PUT /A/alice', 'PUT /CNAME/tok1._domainkey.alice', 'PUT /TXT/_dmarc.alice']);
  });

  it('deletes a removed MX set of this pod, and lists MX values as "priority host"', async () => {
    const mx = { ...rs('alice', 'MX', '7'), properties: { metadata: { 'managed-by': 'podu', 'pod-id': '7' }, MXRecords: [{ preference: 10, exchange: 'mail.example.com' }] } };
    const m = mock({ pages: [{ value: [rs('alice', 'A', '7'), mx] }] });
    expect(await mk(m).listManaged()).toContainEqual({ relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'], podId: 7 });
    await mk(m).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'A', values: ['203.0.113.1'] }]);
    expect(m.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual(['DELETE /MX/alice', 'PUT /A/alice']);
  });

  it('never deletes an untagged MX (platform mail) and deletePod removes only tagged MX', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'MX', '7'), rs('@', 'MX', null), rs('bob', 'MX', '8')] }] });
    await mk(m).deletePod(7);
    expect(m.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual(['DELETE /MX/alice']);
  });

  it('refuses to PUT an MX where an untagged MX sits at the pod name', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'MX', null)] }] });
    await expect(mk(m).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'A', values: ['203.0.113.1'] }, { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'] }]))
      .rejects.toThrow('Name is held by a record Podu does not manage');
    expect(m.writes()).toEqual([]);
  });

  it('dry run logs an MX PUT instead of sending it', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const m = mock();
    await expect(mk(m, { dryRun: true }).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'MX', values: ['10 mail.example.com'] }])).rejects.toMatchObject({ retryable: true });
    expect(m.writes()).toEqual([]);
    expect(info).toHaveBeenCalledWith('[dns dry-run] PUT MX/alice');
  });

  it('lists the whole zone first (no server-side name filter)', async () => {
    const m = mock();
    await mk(m).applyPod(7, 'alice', [cname('alice')]);
    const get = m.calls.find((c) => c.method === 'GET')!;
    expect(get.url).toBe(`${BASE}/recordsets?${API}&$top=1000`);
    expect(get.url).not.toContain('recordsetnamesuffix');
    expect(m.calls.indexOf(get)).toBeLessThan(m.calls.findIndex((c) => c.method === 'PUT'));
  });

  it('DELETEs this pod stale sets before PUTting, and never deletes anything else', async () => {
    const m = mock({
      pages: [{ value: [rs('alice', 'CNAME', '7'), rs('_old.alice', 'TXT', '7'), rs('malice', 'CNAME', '9'), rs('alice', 'MX', null)] }],
    });
    // MX untagged at a needed name would refuse; so only need name 'alice' -> use A: conflicts with untagged MX
    await expect(mk(m).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'A', values: ['203.0.113.1'] }])).rejects.toThrow('Name is held by a record Podu does not manage');
    expect(m.writes()).toEqual([]);
    const m2 = mock({ pages: [{ value: [rs('alice', 'CNAME', '7'), rs('_old.alice', 'TXT', '7'), rs('malice', 'CNAME', '9'), rs('www', 'A', null)] }] });
    await mk(m2).applyPod(7, 'alice', [{ relativeName: 'alice', type: 'A', values: ['203.0.113.1'] }]);
    expect(m2.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual([
      'DELETE /CNAME/alice',
      'DELETE /TXT/_old.alice',
      'PUT /A/alice',
    ]);
  });

  it('refuses a name held by another pod and writes nothing', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'A', '9')] }] });
    const err = await mk(m).applyPod(7, 'alice', [cname('alice'), { relativeName: '_x.alice', type: 'TXT', values: ['v'] }]).catch((e) => e);
    expect(err).toBeInstanceOf(DnsError);
    expect(err).toMatchObject({ message: 'Name is held by another pod', retryable: false });
    expect(m.writes()).toEqual([]);
  });

  it('refuses an untagged set, and a set tagged by something else, and writes nothing', async () => {
    for (const set of [rs('alice', 'CNAME', null), rs('alice', 'CNAME', '7', 'someone-else'), rs('alice', 'CNAME', undefined)]) {
      const m = mock({ pages: [{ value: [rs('_old.alice', 'TXT', '7'), set] }] });
      const err = await mk(m).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
      expect(err).toBeInstanceOf(DnsError);
      expect(err.retryable).toBe(false);
      expect(m.writes()).toEqual([]);
    }
  });

  it('refuses a managed set with a non-numeric pod-id as held by another pod', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'CNAME', 'abc')] }] });
    await expect(mk(m).applyPod(7, 'alice', [cname('alice')])).rejects.toThrow('Name is held by another pod');
    expect(m.writes()).toEqual([]);
  });

  it('never touches malice when applying alice', async () => {
    const m = mock({ pages: [{ value: [rs('malice', 'CNAME', '9'), rs('malice', 'A', null)] }] });
    await mk(m).applyPod(7, 'alice', [cname('alice')]);
    expect(m.writes().map((w) => w.method)).toEqual(['PUT']);
  });

  it('refuses an untagged CNAME exactly at the pod name even if the listing ignores filters', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'CNAME', null), rs('bob', 'A', '3')] }] });
    const err = await mk(m).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
    expect(err).toMatchObject({ message: 'Name is held by a record Podu does not manage', retryable: false });
    expect(m.writes()).toEqual([]);
    expect(m.calls.filter((c) => c.method === 'GET').every((c) => !c.url.includes('recordsetnamesuffix'))).toBe(true);
  });

  it('compares names case-insensitively', async () => {
    const m = mock({ pages: [{ value: [rs('Alice', 'CNAME', null)] }] });
    await expect(mk(m).applyPod(7, 'alice', [cname('alice')])).rejects.toThrow('Name is held by a record Podu does not manage');
    expect(m.writes()).toEqual([]);
    const m2 = mock({ pages: [{ value: [rs('_Vercel.alice', 'TXT', null)] }] });
    await expect(mk(m2).applyPod(7, 'alice', [cname('alice'), { relativeName: '_vercel.alice', type: 'TXT', values: ['v'] }])).rejects.toThrow('does not manage');
    expect(m2.writes()).toEqual([]);
  });

  it('handles a mixed-case Azure type', async () => {
    const m = mock({ pages: [{ value: [{ name: 'alice', type: 'Microsoft.Network/dnszones/cname', properties: { metadata: { 'managed-by': 'podu', 'pod-id': '7' }, CNAMERecord: { cname: 'a.vercel.app' } } }] }] });
    expect(await mk(m).listManaged()).toEqual([{ relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'], podId: 7 }]);
  });

  it('rejects sets outside the pod scope with no writes', async () => {
    const m = mock();
    const err = await mk(m).applyPod(7, 'alice', [cname('bob')]).catch((e) => e);
    expect(err).toMatchObject({ message: 'Record outside pod scope', retryable: false });
    expect(m.writes()).toEqual([]);
    await expect(mk(m).applyPod(7, 'alice', [cname('malice')])).rejects.toThrow('Record outside pod scope');
    expect(m.writes()).toEqual([]);
  });

  it('applyPod with no sets deletes only this pod in-scope tagged sets', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'CNAME', '7'), rs('_x.alice', 'TXT', '7'), rs('bob', 'CNAME', '7'), rs('malice', 'A', '7')] }] });
    await mk(m).applyPod(7, 'alice', []);
    expect(m.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual(['DELETE /CNAME/alice', 'DELETE /TXT/_x.alice']);
  });

  it('uses If-None-Match for new sets, If-Match for listed ones, and maps 412 to retryable', async () => {
    const withEtag = (r: Rs, etag: string) => ({ ...r, etag });
    const m = mock({ pages: [{ value: [withEtag(rs('alice', 'CNAME', '7'), 'e-1'), withEtag(rs('_old.alice', 'TXT', '7'), 'e-2')] }] });
    await mk(m).applyPod(7, 'alice', [cname('alice'), { relativeName: '_new.alice', type: 'TXT', values: ['v'] }]);
    const hdr = (w: Call) => w.headers;
    const del = m.writes().find((w) => w.method === 'DELETE')!;
    const putExisting = m.writes().find((w) => w.url.includes('/CNAME/alice'))!;
    const putNew = m.writes().find((w) => w.url.includes('/TXT/_new.alice'))!;
    expect(hdr(del)['If-Match']).toBe('e-2');
    expect(hdr(putExisting)['If-Match']).toBe('e-1');
    expect(hdr(putNew)['If-None-Match']).toBe('*');
    expect(hdr(putNew)['If-Match']).toBeUndefined();
    const m2 = mock({ respond: (c) => (c.method === 'PUT' ? json({}, 412) : undefined) });
    await expect(mk(m2).applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ message: 'Records changed while saving', retryable: true });
  });

  it('refuses before any write when a set to overwrite or delete has no etag', async () => {
    const noEtag = (r: Rs): Rs => ({ ...r, etag: undefined });
    const e1 = rs('alice', 'CNAME', '7');
    const m = mock({ pages: [{ value: [e1, noEtag(rs('_old.alice', 'TXT', '7'))] }] });
    await expect(mk(m).applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ message: 'Azure DNS returned an unexpected response', retryable: true });
    expect(m.writes()).toEqual([]);
    const m2 = mock({ pages: [{ value: [noEtag(rs('alice', 'CNAME', '7'))] }] });
    await expect(mk(m2).applyPod(7, 'alice', [cname('alice', 'b.vercel.app')])).rejects.toThrow('unexpected response');
    expect(m2.writes()).toEqual([]);
    const m3 = mock({ pages: [{ value: [e1, noEtag(rs('_old.alice', 'TXT', '7'))] }] });
    await expect(mk(m3).deletePod(7)).rejects.toThrow('unexpected response');
    expect(m3.writes()).toEqual([]);
  });

  it('DELETE in deletePod carries If-Match', async () => {
    const m = mock({ pages: [{ value: [{ ...rs('alice', 'CNAME', '7'), etag: 'e-9' }] }] });
    await mk(m).deletePod(7);
    expect(m.writes()[0].headers['If-Match']).toBe('e-9');
  });

  it('rejects invalid record shapes before any write', async () => {
    for (const bad of [{ relativeName: 'alice', type: 'CNAME' as const, values: ['a.x', 'b.x'] }, { relativeName: 'alice', type: 'A' as const, values: [] }]) {
      const m = mock({ pages: [{ value: [rs('_old.alice', 'TXT', '7')] }] });
      await expect(mk(m).applyPod(7, 'alice', [bad])).rejects.toMatchObject({ message: 'Invalid record set', retryable: false });
      expect(m.writes()).toEqual([]);
    }
  });

  it('pod-id must be a canonical positive integer', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'CNAME', '007'), rs('bob', 'CNAME', '0')] }] });
    expect(await mk(m).listManaged()).toEqual([]);
  });

  it('dryRun makes no PUT or DELETE, logs each planned call once, then fails retryably so the pod stays pending', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const m = mock({ pages: [{ value: [rs('_old.alice', 'TXT', '7')] }] });
    await expect(mk(m, { dryRun: true }).applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ message: 'DNS dry run: not applied', retryable: true });
    expect(m.writes()).toEqual([]);
    expect(m.calls.some((c) => c.url === TOKEN_URL)).toBe(true);
    expect(info.mock.calls).toEqual([['[dns dry-run] DELETE TXT/_old.alice'], ['[dns dry-run] PUT CNAME/alice']]);
    expect(JSON.stringify(info.mock.calls)).not.toContain('SUPER-SECRET');
  });

  it('maps 429, 5xx and 401/403 (credentials) to retryable, other statuses to non-retryable, with no body in the message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [status, retryable] of [[429, true], [500, true], [503, true], [400, false], [404, false], [409, false], [401, true], [403, true]] as const) {
      const m = mock({ respond: (c) => (c.method === 'PUT' ? json({ error: 'INTERNAL-DETAIL' }, status) : undefined) });
      const err = await mk(m).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
      expect(err).toBeInstanceOf(DnsError);
      expect(err.retryable).toBe(retryable);
      expect(err.message).toBe(`Azure DNS PUT CNAME/alice failed with status ${status}`);
      expect(err.message).not.toContain('INTERNAL-DETAIL');
    }
  });

  it('treats network errors and timeouts as retryable without leaking details', async () => {
    const m = mock({ respond: (c) => { if (c.method === 'PUT') throw new Error('socket hang up SUPER-SECRET'); return undefined; } });
    const err = await mk(m).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
    expect(err).toMatchObject({ retryable: true });
    expect(err.message).toBe('Azure DNS PUT CNAME/alice failed: network error');
    expect(String(err.message)).not.toContain('SUPER-SECRET');
  });

  it('token failures are DnsErrors that never include the secret or body', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const m = mock({ respond: (c) => (c.url === TOKEN_URL ? json({ error: 'invalid_client SUPER-SECRET' }, 401) : undefined) });
    const err = await mk(m).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
    expect(err).toBeInstanceOf(DnsError);
    expect(err.retryable).toBe(true);
    expect(err.message).not.toContain('SUPER-SECRET');
    expect(err.message).not.toContain('invalid_client');
    const m2 = mock({ respond: (c) => (c.url === TOKEN_URL ? json({}, 503) : undefined) });
    await expect(mk(m2).applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ retryable: true });
  });

  it('rejected credentials (token 400/401, ARM 401/403) are retryable and log one distinct error without secrets', async () => {
    const cases: [string, (c: Call) => Response | undefined][] = [
      ['token 400', (c) => (c.url === TOKEN_URL ? json({ error: 'invalid_client', error_description: 'AADSTS7000222 expired SUPER-SECRET' }, 400) : undefined)],
      ['token 401', (c) => (c.url === TOKEN_URL ? json({ error: 'invalid_client SUPER-SECRET' }, 401) : undefined)],
      ['ARM 401', (c) => (c.method === 'GET' ? json({ error: 'InvalidAuthenticationToken' }, 401) : undefined)],
      ['ARM 403', (c) => (c.method === 'PUT' ? json({ error: 'AuthorizationFailed' }, 403) : undefined)],
    ];
    for (const [label, respond] of cases) {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const err = await mk(mock({ respond })).applyPod(7, 'alice', [cname('alice')]).catch((e) => e);
      expect(err, label).toBeInstanceOf(DnsError);
      expect(err.retryable, label).toBe(true);
      expect(spy.mock.calls, label).toEqual([['Azure DNS credentials rejected — renew the client secret']]);
      expect(JSON.stringify(spy.mock.calls) + err.message, label).not.toMatch(/SUPER-SECRET|tok-|invalid_client|AADSTS/);
      spy.mockRestore();
    }
  });

  it('an ARM 401 drops the cached token so the next call fetches a fresh one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const m = mock({ respond: (c) => (c.method === 'GET' && fail ? ((fail = false), json({}, 401)) : undefined) });
    const p = mk(m);
    await expect(p.applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ retryable: true });
    await p.applyPod(7, 'alice', [cname('alice')]);
    expect(m.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  it('a non-credential 400 from ARM logs nothing', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const m = mock({ respond: (c) => (c.method === 'PUT' ? json({}, 400) : undefined) });
    await expect(mk(m).applyPod(7, 'alice', [cname('alice')])).rejects.toMatchObject({ retryable: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it('every request uses an abort signal timeout', async () => {
    const m = mock();
    await mk(m).applyPod(7, 'alice', [cname('alice')]);
    for (const [, init] of m.impl_.mock.calls) expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('deletePod lists the whole zone, deletes only this pod, 404 counts as success', async () => {
    const m = mock({
      pages: [{ value: [rs('alice', 'CNAME', '7'), rs('_x.alice', 'TXT', '7'), rs('bob', 'CNAME', '8'), rs('www', 'A', null)] }],
      respond: (c) => (c.method === 'DELETE' && c.url.includes('/TXT/') ? json({}, 404) : undefined),
    });
    await mk(m).deletePod(7);
    expect(m.calls.find((c) => c.method === 'GET')!.url).toBe(`${BASE}/recordsets?${API}&$top=1000`);
    expect(m.writes().map((w) => `${w.method} ${w.url.replace(BASE, '').split('?')[0]}`)).toEqual(['DELETE /CNAME/alice', 'DELETE /TXT/_x.alice']);
  });

  it('deletePod with nothing to delete is a no-op; dryRun deletePod logs only', async () => {
    const m = mock({ pages: [{ value: [rs('bob', 'CNAME', '8')] }] });
    await mk(m).deletePod(7);
    expect(m.writes()).toEqual([]);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const m2 = mock({ pages: [{ value: [rs('alice', 'CNAME', '7')] }] });
    await expect(mk(m2, { dryRun: true }).deletePod(7)).rejects.toMatchObject({ message: 'DNS dry run: not applied', retryable: true });
    expect(m2.writes()).toEqual([]);
    expect(info.mock.calls).toEqual([['[dns dry-run] DELETE CNAME/alice']]);
    // A dry run with nothing to change has nothing left unapplied.
    await mk(mock({ pages: [{ value: [rs('bob', 'CNAME', '8')] }] }), { dryRun: true }).deletePod(7);
  });

  it('deletePod surfaces a DELETE failure other than 404 as a retryable error', async () => {
    const m = mock({ pages: [{ value: [rs('alice', 'CNAME', '7')] }], respond: (c) => (c.method === 'DELETE' ? json({}, 500) : undefined) });
    await expect(mk(m).deletePod(7)).rejects.toMatchObject({ retryable: true, message: 'Azure DNS DELETE CNAME/alice failed with status 500' });
  });

  it('listManaged follows nextLink, keeps only managed-by=podu, skips non-numeric pod-id', async () => {
    const next = `${BASE}/recordsets?${API}&page=2`;
    const m = mock({
      pages: [
        { value: [{ ...rs('alice', 'CNAME', '7'), properties: { metadata: { 'managed-by': 'podu', 'pod-id': '7' }, CNAMERecord: { cname: 'a.vercel.app' } } }, rs('www', 'A', null)], nextLink: next },
        { value: [{ name: 'bob', type: 'Microsoft.Network/dnszones/A', properties: { metadata: { 'managed-by': 'podu', 'pod-id': '8' }, ARecords: [{ ipv4Address: '203.0.113.9' }] } }, rs('x', 'A', 'nope'), rs('y', 'A', '9', 'other')] },
      ],
    });
    const out = await mk(m).listManaged();
    expect(out).toEqual([
      { relativeName: 'alice', type: 'CNAME', values: ['a.vercel.app'], podId: 7 },
      { relativeName: 'bob', type: 'A', values: ['203.0.113.9'], podId: 8 },
    ]);
    expect(m.calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('refuses to follow a nextLink that leaves management.azure.com', async () => {
    const m = mock({ pages: [{ value: [], nextLink: 'https://evil.example/steal?page=2' }] });
    await expect(mk(m).listManaged()).rejects.toBeInstanceOf(DnsError);
    expect(m.calls.some((c) => c.url.includes('evil.example'))).toBe(false);
  });
});

describe('azureConfigFromEnv', () => {
  const keys = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SUBSCRIPTION_ID', 'AZURE_DNS_RESOURCE_GROUP', 'AZURE_DNS_ZONE', 'DNS_DRY_RUN'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => keys.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; }));
  afterEach(() => keys.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

  it('reads env lazily and reports missing names only', () => {
    process.env.AZURE_CLIENT_SECRET = 'TOP-SECRET-VALUE';
    let msg = '';
    try { azureConfigFromEnv(); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain('AZURE_TENANT_ID');
    expect(msg).toContain('AZURE_DNS_ZONE');
    expect(msg).not.toContain('AZURE_CLIENT_SECRET');
    expect(msg).not.toContain('TOP-SECRET-VALUE');
  });

  it('returns the config, with dryRun only for DNS_DRY_RUN=1', () => {
    const vals = { AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's', AZURE_SUBSCRIPTION_ID: 'sub', AZURE_DNS_RESOURCE_GROUP: 'rg', AZURE_DNS_ZONE: 'podu.dev' };
    Object.assign(process.env, vals);
    expect(azureConfigFromEnv()).toEqual({ tenantId: 't', clientId: 'c', clientSecret: 's', subscriptionId: 'sub', resourceGroup: 'rg', zone: 'podu.dev', dryRun: false });
    process.env.DNS_DRY_RUN = '1';
    expect(azureConfigFromEnv().dryRun).toBe(true);
    process.env.DNS_DRY_RUN = 'true';
    expect(azureConfigFromEnv().dryRun).toBe(false);
  });

  it('importing the module does not read env', async () => {
    const spy = vi.spyOn(process, 'env', 'get');
    vi.resetModules();
    await import('@/lib/dns/azure');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
