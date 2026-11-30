import { describe, it, expect } from 'vitest';
import { buildEditRecords, buildRecords, EMAIL_AUTH_NEEDS_MX, isDkimKey, isSpf, validateRecords, type DkimCnameEntry, type PodRecords, type TxtEntry } from '@/lib/pods/records';
import { DKIM_SELECTORS, PICK_PRESET, PICK_SELECTOR } from '@/lib/pods/txt-presets';
import { isProtectedName } from '@/lib/dns/protected';
import { validateHostname } from '@/lib/pods/validate';

const MX = [{ priority: 10, host: 'mx.example.com' }];
const A = ['8.8.8.8'];
const NEEDS_MX = { ok: false, error: EMAIL_AUTH_NEEDS_MX };
const claim = (txt: TxtEntry[], dkimCname?: DkimCnameEntry[]) => buildRecords({ host: 'server', target: '8.8.8.8', txt, dkimCname });
const withMxEdit = (txt: TxtEntry[], dkimCname?: DkimCnameEntry[]) => buildEditRecords({ host: 'server', target: '8.8.8.8', txt, dkimCname }, MX);

describe('email-auth presets without MX are refused', () => {
  const entries: TxtEntry[] = [
    { preset: 'spf', value: 'v=spf1 -all' },
    { preset: 'dmarc', value: 'v=DMARC1; p=none' },
    ...DKIM_SELECTORS.map((selector): TxtEntry => ({ preset: 'dkim', selector, value: 'p=abc' })),
  ];
  for (const e of entries) it(`${e.preset} ${e.selector ?? ''}`, () => expect(claim([e])).toEqual(NEEDS_MX));
  it('a DKIM CNAME on any listed selector without MX', () => {
    for (const selector of DKIM_SELECTORS) expect(claim([], [{ selector, target: 'a.example.com' }])).toEqual(NEEDS_MX);
  });
});

describe('a record name never comes from the request', () => {
  const bad = ['_x', '_dmarc', 's1._domainkey', '@', 'a.b._domainkey', '__proto__', 'constructor', '*', 'mail', 'www', '_x._y', '_vercel'];
  for (const label of bad) {
    it(`a label ${JSON.stringify(label)} instead of a preset`, () => {
      expect(claim([{ label, value: 'p=abc' } as never])).toEqual({ ok: false, error: PICK_PRESET });
      expect(withMxEdit([{ label, value: 'p=abc' } as never])).toEqual({ ok: false, error: PICK_PRESET });
    });
  }
  it('a preset id that only looks like one is refused', () => {
    for (const preset of ['Custom', 'github-org', 'ATPROTO', ' atproto', '__proto__', 'constructor', 'toString', 'vercel', 'vercel-shared'])
      expect(claim([{ preset: preset as never, value: 'x' }]), preset).toEqual({ ok: false, error: PICK_PRESET });
  });
  it('dkimCname with a dotted, underscore, empty or unlisted selector', () => {
    for (const selector of ['a.b', '_x', '', '-x', 'x._domainkey', '__proto__', 'S1', 's1.', ' s1 ', 'constructor'])
      expect(withMxEdit([], [{ selector: selector as never, target: 'a.example.com' }]), selector).toEqual({ ok: false, error: PICK_SELECTOR });
  });
  it('a DKIM key with a dotted or unlisted selector', () => {
    for (const selector of ['a.b', 'x._domainkey', '__proto__', 'S1', 'zmail'])
      expect(withMxEdit([{ preset: 'dkim', selector: selector as never, value: 'p=a' }]), selector).toEqual({ ok: false, error: PICK_SELECTOR });
  });
  it('stored records with a "__proto__" or "constructor" key are refused', () => {
    const r = JSON.parse('{"@":{"A":["8.8.8.8"]},"__proto__":{"TXT":["x"]}}') as PodRecords;
    expect(validateRecords(r).ok).toBe(false);
    expect(validateRecords({ '@': { A }, constructor: { TXT: ['x'] } } as PodRecords).ok).toBe(false);
  });
});

describe('SPF smuggling on the pod name', () => {
  it('leading space, upper case and the bare version are SPF: the SPF preset needs MX, other pod-name presets refuse them', () => {
    for (const value of [' v=spf1 -all', 'V=SPF1 -all', 'v=SpF1', 'v=spf1 ']) {
      expect(claim([{ preset: 'spf', value }]), value).toEqual(NEEDS_MX);
      expect(claim([{ preset: 'at-other', value }]), value).toEqual({ ok: false, error: 'For an SPF record, pick SPF (email).' });
      for (const preset of ['search-console', 'replit', 'zoho'] as const) expect(claim([{ preset, value }]).ok, `${preset} ${value}`).toBe(false);
    }
  });
  it('stored (untrimmed) values are detected too', () => {
    expect(validateRecords({ '@': { A, TXT: ['  v=spf1 -all'] } })).toEqual(NEEDS_MX);
  });
  it('a tab after v=spf1 is not printable ASCII, so it is refused', () => expect(claim([{ preset: 'at-other', value: 'v=spf1\t-all' }]).ok).toBe(false));
  it('two SPF values in different case are refused even with MX', () =>
    expect(withMxEdit([{ preset: 'spf', value: 'v=spf1 -all' }, { preset: 'spf', value: 'V=SPF1 ~all' }]).ok).toBe(false));
  it('isSpf matches only the RFC 7208 version section', () => {
    expect(isSpf('v=spf10')).toBe(false);
    expect(isSpf('v=spf1x')).toBe(false);
    expect(isSpf('xv=spf1')).toBe(false);
  });
});

describe('DKIM and DMARC values', () => {
  it('isDkimKey edge cases', () => {
    expect(isDkimKey('p=')).toBe(true);
    expect(isDkimKey('k=rsa; t=s; p=abc')).toBe(true);
    expect(isDkimKey('p=abc; v=DKIM1')).toBe(false);
    expect(isDkimKey('v=DKIM2; p=abc')).toBe(false);
    expect(isDkimKey('v=DKIM1')).toBe(false);
    expect(isDkimKey('p=a; p=b')).toBe(false);
    expect(isDkimKey('p=abc;;')).toBe(false);
    expect(isDkimKey('v=spf1 -all')).toBe(false);
    expect(isDkimKey('')).toBe(false);
  });
  it('DMARC value case-sensitive and first tag', () => {
    expect(withMxEdit([{ preset: 'dmarc', value: 'v=dmarc1; p=none' }]).ok).toBe(false);
    expect(withMxEdit([{ preset: 'dmarc', value: 'p=none; v=DMARC1' }]).ok).toBe(false);
    expect(withMxEdit([{ preset: 'dmarc', value: 'v=DMARC1;p=none' }]).ok).toBe(true);
    expect(withMxEdit([{ preset: 'dmarc', value: 'v=DMARC10; p=none' }]).ok).toBe(false);
  });
  it('a DKIM CNAME may not point into podu.dev in any form', () => {
    for (const target of ['x.podu.dev', 'X.PODU.DEV.', 'podu.dev', '_d._domainkey.alice.podu.dev']) expect(withMxEdit([], [{ selector: 's1', target }]).ok, target).toBe(false);
  });
  it('a DKIM CNAME target with an underscore label over 63 characters is refused', () =>
    expect(validateHostname(`_${'a'.repeat(63)}.example.com`, { underscoreLabels: true }).ok).toBe(false));
});

describe('MX removal paths', () => {
  it('owner edit with mx: [] strips SPF, _dmarc, DKIM TXT and CNAME and SPF-shaped values on any name, keeping other TXT', () => {
    const out = buildEditRecords(
      {
        host: 'server', target: '8.8.8.8', mx: [],
        txt: [
          { preset: 'spf', value: 'V=SPF1 -all' },
          { preset: 'at-other', value: 'keep' },
          { preset: 'dmarc', value: 'v=DMARC1; p=none' },
          { preset: 'dkim', selector: 's1', value: 'p=a' },
          { preset: 'fly', value: 'v=spf1 -all' },
        ],
        dkimCname: [{ selector: 'k1', target: 'a.example.com' }],
      },
      MX,
    );
    expect(out).toEqual({ ok: true, records: { '@': { A, TXT: ['keep'] } } });
  });
});

describe('protected-name guard', () => {
  it('podu.dev own names stay protected; pod email-auth names are writable', () => {
    for (const n of ['_dmarc', '_DMARC.', 'x._domainkey', 'X._DomainKey.', 'selector1._domainkey', 'selector2._domainkey', '_psl', '_vercel', '_vercel.', '@', 'www',
      'x._domainkey.www', '_dmarc.www', 'x._domainkey._dmarc', 'x._domainkey.selector1', '_x._domainkey.alice', 'xn--a._domainkey.*'])
      expect(isProtectedName(n), n).toBe(true);
    for (const n of ['x._domainkey.alice', '_dmarc.alice', 'alice', '_x.alice']) expect(isProtectedName(n), n).toBe(false);
  });
});
