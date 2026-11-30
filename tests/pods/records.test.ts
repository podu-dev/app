import { describe, it, expect } from 'vitest';
import { buildEditRecords, buildRecords, MX_SWITCH, resolveEditMx, validateRecords, toRecordSets, TXT_LABEL_MAX, TXT_LABEL_RE } from '@/lib/pods/records';

describe('buildRecords', () => {
  it('CNAME host', () => expect(buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com' }))
    .toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' } } }));
  it('server → A', () => {
    expect(buildRecords({ host: 'server', target: '8.8.8.8' })).toEqual({ ok: true, records: { '@': { A: ['8.8.8.8'] } } });
  });
  it('adds TXT records under the pod from presets', () => expect(buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'discord', value: 'dh=abc' }] }))
    .toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' }, _discord: { TXT: ['dh=abc'] } } }));
  it('rejects bad target', () => expect(buildRecords({ host: 'netlify', target: '10.0.0.1' }).ok).toBe(false));
  it('rejects private IP for server', () => expect(buildRecords({ host: 'server', target: '192.168.1.1' }).ok).toBe(false));
  it('rejects a TXT label instead of a preset, and more than 5 TXT names', () => {
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [{ label: 'verify', value: 'x' } as never] }).ok).toBe(false);
    const txt = [
      { preset: 'atproto', value: 'did=did:plc:a' },
      { preset: 'discord', value: 'dh=ab' },
      { preset: 'railway', value: 'railway-verify=a' },
      { preset: 'codeberg', value: 'https://codeberg.org/a/b.git' },
      { preset: 'custom', name: '_one', value: 'x' },
      { preset: 'custom', name: '_two', value: 'x' },
    ] as const;
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [...txt].slice(0, 5) }).ok).toBe(true);
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [...txt] }).ok).toBe(false);
  });
});

describe('TXT names', () => {
  it('a TXT name is one DNS label: at most 63 characters, underscore included', () => {
    expect(TXT_LABEL_MAX).toBe(63);
    expect(TXT_LABEL_RE.test(`_${'a'.repeat(62)}`)).toBe(true);
    expect(TXT_LABEL_RE.test(`_${'a'.repeat(63)}`)).toBe(false);
    expect(TXT_LABEL_RE.test('_a')).toBe(true);
    expect(TXT_LABEL_RE.test('_')).toBe(false);
  });
  it('a 64-character TXT name is refused in stored records', () => {
    expect(validateRecords({ '@': { CNAME: 'a.vercel.app' }, [`_${'a'.repeat(63)}`]: { TXT: ['x'] } }).ok).toBe(false);
    expect(validateRecords({ '@': { CNAME: 'a.vercel.app' }, [`_${'a'.repeat(62)}`]: { TXT: ['x'] } }).ok).toBe(true);
  });
  it('the GitHub Pages name with a 39-character login is 63 characters and fits', () => {
    const login = 'a'.repeat(39);
    const built = buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [{ preset: 'ghpages', value: 'x' }] }, { ctx: { login, podName: 'p' } });
    expect(built).toEqual({ ok: true, records: { '@': { CNAME: 'a.vercel.app' }, [`_github-pages-challenge-${login}`]: { TXT: ['x'] } } });
  });
  it('the error for a name without an underscore gives _atproto as the example', () => {
    expect(validateRecords({ '@': { CNAME: 'a.example.com' }, verify: { TXT: ['x'] } })).toEqual({
      ok: false,
      error: 'TXT names must start with an underscore, like _atproto.',
    });
  });
});

describe('validateRecords', () => {
  it('NS refused unless allowNs', () => {
    const r = { '@': { NS: ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'] } };
    expect(validateRecords(r).ok).toBe(false);
    expect(validateRecords(r, { allowNs: true }).ok).toBe(true);
  });
  it('NS must be exclusive', () =>
    expect(validateRecords({ '@': { NS: ['a.example.com', 'b.example.com'] }, _x: { TXT: ['y'] } }, { allowNs: true }).ok).toBe(false));
  it('CNAME cannot mix with A', () => expect(validateRecords({ '@': { CNAME: 'a.example.com', A: ['8.8.8.8'] } }).ok).toBe(false));
  it('"@" required', () => expect(validateRecords({ _x: { TXT: ['y'] } }).ok).toBe(false));
});

describe('toRecordSets', () => {
  it('maps names', () => expect(toRecordSets('alice', { '@': { CNAME: 'cname.vercel-dns.com' }, _vercel: { TXT: ['v'] } })).toEqual([
    { relativeName: 'alice', type: 'CNAME', values: ['cname.vercel-dns.com'] },
    { relativeName: '_vercel.alice', type: 'TXT', values: ['v'] },
  ]));
});

describe('buildRecords canonical forms', () => {
  it('rejects non-canonical IPv4 for server', () => {
    expect(buildRecords({ host: 'server', target: '8.8.8' }).ok).toBe(false);
    expect(buildRecords({ host: 'server', target: '008.008.008.008' }).ok).toBe(false);
  });
  it('rejects a non-IP server target', () => expect(buildRecords({ host: 'server', target: 'example.com' }).ok).toBe(false));
});

describe('validateRecords strictness', () => {
  it('rejects uppercase / trailing-dot CNAME but buildRecords normalises', () => {
    expect(validateRecords({ '@': { CNAME: 'Cname.Vercel-dns.com' } }).ok).toBe(false);
    expect(validateRecords({ '@': { CNAME: 'cname.vercel-dns.com.' } }).ok).toBe(false);
    expect(buildRecords({ host: 'vercel', target: ' Cname.Vercel-DNS.com. ' }))
      .toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
  });
  it('rejects non-canonical NS hosts', () =>
    expect(validateRecords({ '@': { NS: ['A.example.com', 'b.example.com'] } }, { allowNs: true }).ok).toBe(false));
  it('rejects a malformed MX value on "@"', () => expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: ['x'] } } as never)).toEqual({ ok: false, error: 'Invalid records.' }));
  it('rejects MX next to NS', () =>
    expect(validateRecords({ '@': { NS: ['a.example.com', 'b.example.com'], MX: [{ priority: 10, host: 'mx.example.com' }] } }, { allowNs: true }).ok).toBe(false));
  it('rejects wrong types without throwing', () => {
    expect(validateRecords({ '@': { CNAME: ['a.example.com'] } } as never)).toEqual({ ok: false, error: 'Invalid records.' });
    expect(validateRecords({ '@': { CNAME: 5 } } as never).ok).toBe(false);
    expect(validateRecords({ '@': { A: '8.8.8.8' } } as never).ok).toBe(false);
    expect(validateRecords(null as never).ok).toBe(false);
    expect(validateRecords([] as never).ok).toBe(false);
  });
  it('rejects null sub-label without throwing', () =>
    expect(validateRecords({ '@': { CNAME: 'a.example.com' }, _x: null } as never).ok).toBe(false));
  it('rejects __proto__ and constructor as a preset', () => {
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [{ preset: '__proto__' as never, value: 'x' }] }).ok).toBe(false);
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app', txt: [{ preset: 'constructor' as never, value: 'x' }] }).ok).toBe(false);
  });
  it('toRecordSets skips empty arrays', () =>
    expect(toRecordSets('a', { '@': { CNAME: 'x.example.com', A: [] } })).toEqual([{ relativeName: 'a', type: 'CNAME', values: ['x.example.com'] }]));
});

const IPV4_ONLY = 'Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.';
const MX = (priority: number, host: string) => ({ priority, host });

describe('IPv4 only', () => {
  it.each(['2606:4700:4700::1111', '2606:4700:4700:0:0:0:0:1111', '::1', '8.8.8.8, 2606:4700::1111'])('a server target %s is refused with the IPv4-only message', (t) =>
    expect(buildRecords({ host: 'server', target: t })).toEqual({ ok: false, error: IPV4_ONLY }));
  it('an IPv6 target on a CNAME host gets the same message', () =>
    expect(buildRecords({ host: 'vercel', target: '2606:4700::1111' })).toEqual({ ok: false, error: IPV4_ONLY }));
  it('stored AAAA records are an unsupported type', () => {
    expect(validateRecords({ '@': { AAAA: ['2606:4700:4700::1111'] } } as never)).toEqual({ ok: false, error: 'Unsupported record type.' });
    expect(validateRecords({ '@': { A: ['8.8.8.8'], AAAA: ['2606:4700:4700::1111'] } } as never)).toEqual({ ok: false, error: 'Unsupported record type.' });
  });
  it('a hostname server target asks for an IPv4 address', () =>
    expect(buildRecords({ host: 'server', target: 'example.com' })).toEqual({ ok: false, error: "Enter your server's public IPv4 address." }));
});

describe('A: 1–2 public IPv4 addresses', () => {
  it.each(['8.8.8.8, 1.1.1.1', '8.8.8.8 1.1.1.1', ' 8.8.8.8 ,1.1.1.1 ', '8.8.8.8,\n1.1.1.1'])('builds two A values from %j', (t) =>
    expect(buildRecords({ host: 'server', target: t })).toEqual({ ok: true, records: { '@': { A: ['8.8.8.8', '1.1.1.1'] } } }));
  it('refuses three addresses', () => {
    expect(buildRecords({ host: 'server', target: '8.8.8.8, 1.1.1.1, 9.9.9.9' })).toEqual({ ok: false, error: 'Use 1 or 2 IPv4 addresses.' });
    expect(validateRecords({ '@': { A: ['8.8.8.8', '1.1.1.1', '9.9.9.9'] } })).toEqual({ ok: false, error: 'Use 1 or 2 IPv4 addresses.' });
    expect(validateRecords({ '@': { A: [] } }).ok).toBe(false);
  });
  it('refuses duplicate addresses', () => {
    expect(buildRecords({ host: 'server', target: '8.8.8.8, 8.8.8.8' })).toEqual({ ok: false, error: 'Each IP address must be different.' });
    expect(validateRecords({ '@': { A: ['8.8.8.8', '8.8.8.8'] } })).toEqual({ ok: false, error: 'Each IP address must be different.' });
  });
  it('a private second address is refused', () => expect(buildRecords({ host: 'server', target: '8.8.8.8, 10.0.0.1' }).ok).toBe(false));
  it('toRecordSets puts both addresses in one A set', () =>
    expect(toRecordSets('alice', { '@': { A: ['8.8.8.8', '1.1.1.1'] } })).toEqual([{ relativeName: 'alice', type: 'A', values: ['8.8.8.8', '1.1.1.1'] }]));
});

describe('CNAME: exactly one, exclusive with A and MX', () => {
  it('two host names are refused', () =>
    expect(buildRecords({ host: 'vercel', target: 'a.vercel.app, b.vercel.app' })).toEqual({ ok: false, error: 'A CNAME points at exactly one host name.' }));
  it('CNAME with MX is refused, from buildRecords and validateRecords', () => {
    const msg = 'MX records can only sit next to A records, not a CNAME.';
    expect(buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com', mx: [MX(10, 'mx.example.com')] })).toEqual({ ok: false, error: msg });
    expect(validateRecords({ '@': { CNAME: 'cname.vercel-dns.com', MX: [MX(10, 'mx.example.com')] } })).toEqual({ ok: false, error: msg });
  });
  it('MX alone (no A) is refused', () =>
    expect(validateRecords({ '@': { MX: [MX(10, 'mx.example.com')] } }).ok).toBe(false));
});

describe('MX on the pod name', () => {
  it('builds MX next to A, normalising the host', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [MX(10, ' Mail.Example.com. '), MX(20, 'backup.example.com')] })).toEqual({
      ok: true,
      records: { '@': { A: ['8.8.8.8'], MX: [MX(10, 'mail.example.com'), MX(20, 'backup.example.com')] } },
    }));
  it('an empty mx list adds nothing', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [] })).toEqual({ ok: true, records: { '@': { A: ['8.8.8.8'] } } }));
  it('accepts priority 0 and 65535', () =>
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [MX(0, 'a.example.com'), MX(65535, 'b.example.com')] } })).toEqual({ ok: true }));
  it.each([-1, 65536, 1.5, Number.NaN])('refuses priority %s', (p) =>
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [MX(p, 'mx.example.com')] } })).toEqual({ ok: false, error: 'An MX priority is a whole number from 0 to 65535.' }));
  it('refuses 0 or 6 entries', () => {
    const err = { ok: false, error: 'Add 1 to 5 MX records.' };
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [] } })).toEqual(err);
    const six = Array.from({ length: 6 }, (_, i) => MX(i, `mx${i}.example.com`));
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: six } })).toEqual(err);
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: six })).toEqual(err);
  });
  it('refuses an IP address as the mail server', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [MX(10, '203.0.113.5')] })).toEqual({ ok: false, error: 'An MX record points at a host name, not an IP address.' }));
  it.each(['podu.dev', 'mail.podu.dev'])('refuses a podu.dev mail server %s', (h) =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [MX(10, h)] })).toEqual({ ok: false, error: "A mail server can't be a podu.dev address." }));
  it.each(['localhost', 'bad_host.com', ''])('refuses an invalid host %j', (h) =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [MX(10, h)] })).toEqual({ ok: false, error: 'Enter the mail server as a host name like mail.example.com.' }));
  it('refuses a duplicate mail server', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', mx: [MX(10, 'mx.example.com'), MX(20, 'MX.example.com')] })).toEqual({ ok: false, error: 'Each mail server must be different.' }));
  it('stored MX must be canonical and well-formed', () => {
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [MX(10, 'MX.example.com')] } }).ok).toBe(false);
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [{ priority: '10', host: 'mx.example.com' }] } } as never)).toEqual({ ok: false, error: 'Invalid records.' });
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'mx.example.com', extra: 1 }] } } as never)).toEqual({ ok: false, error: 'Invalid records.' });
    expect(validateRecords({ '@': { A: ['8.8.8.8'], MX: [null] } } as never)).toEqual({ ok: false, error: 'Invalid records.' });
  });
  it('MX is never allowed on a sub-label', () =>
    expect(validateRecords({ '@': { A: ['8.8.8.8'] }, _mail: { MX: [MX(10, 'mx.example.com')] } } as never)).toEqual({ ok: false, error: 'Unsupported record type.' }));
  it('toRecordSets writes MX as "priority host" values', () =>
    expect(toRecordSets('alice', { '@': { A: ['8.8.8.8'], MX: [MX(10, 'mail.example.com'), MX(20, 'b.example.com')] } })).toEqual([
      { relativeName: 'alice', type: 'A', values: ['8.8.8.8'] },
      { relativeName: 'alice', type: 'MX', values: ['10 mail.example.com', '20 b.example.com'] },
    ]));
});

describe('MX is request-only for users', () => {
  const kept = [MX(10, 'mail.example.com')];
  const onRequest = { ok: false, error: 'Email (MX) records are added on request. Ask from My Pods.' };
  it('resolveEditMx: omitted keeps the current list, [] removes it, entries are refused', () => {
    expect(resolveEditMx({ host: 'server', target: '8.8.8.8' }, kept)).toEqual({ ok: true, mx: kept });
    expect(resolveEditMx({ host: 'server', target: '8.8.8.8', mx: [] }, kept)).toEqual({ ok: true, mx: [] });
    expect(resolveEditMx({ host: 'server', target: '8.8.8.8', mx: kept }, kept)).toEqual(onRequest);
    expect(resolveEditMx({ host: 'server', target: '8.8.8.8', mx: kept }, [])).toEqual(onRequest);
  });
  it('resolveEditMx: kept MX blocks a move to a CNAME host; removing it in the same edit does not', () => {
    expect(resolveEditMx({ host: 'vercel', target: 'cname.vercel-dns.com' }, kept)).toEqual({ ok: false, error: MX_SWITCH });
    expect(resolveEditMx({ host: 'vercel', target: 'cname.vercel-dns.com', mx: [] }, kept)).toEqual({ ok: true, mx: [] });
    expect(resolveEditMx({ host: 'vercel', target: 'cname.vercel-dns.com' }, [])).toEqual({ ok: true, mx: [] });
  });
  it('buildEditRecords keeps the current MX next to the new A records', () => {
    expect(buildEditRecords({ host: 'server', target: '1.1.1.1' }, kept)).toEqual({ ok: true, records: { '@': { A: ['1.1.1.1'], MX: kept } } });
    expect(buildEditRecords({ host: 'server', target: '1.1.1.1', mx: [] }, kept)).toEqual({ ok: true, records: { '@': { A: ['1.1.1.1'] } } });
  });
});
