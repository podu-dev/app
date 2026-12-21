import { describe, it, expect } from 'vitest';
import {
  buildEditRecords,
  buildRecords,
  buildUnpointedRecords,
  DUPLICATE_VALUE,
  EMAIL_AUTH_NEEDS_MX,
  MAX_AT_TXT,
  MAX_DKIM,
  MAX_TXT_NAMES,
  MX_SWITCH,
  TXT_AT_NEEDS_A,
  TXT_SET_CHARS_MAX,
  TXT_SWITCH,
  toRecordSets,
  validateRecords,
  withoutEmailAuth,
  type PodRecords,
  type TxtEntry,
} from '@/lib/pods/records';
import { PICK_SELECTOR } from '@/lib/pods/txt-presets';
import { TXT_VALUE_MAX, validateTxtValue } from '@/lib/pods/validate';

const MX = [{ priority: 10, host: 'mx.example.com' }];
const A = ['8.8.8.8'];
const DKIM_KEY = 'v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA';
const ok = { ok: true };
const withMxAt = (extra: PodRecords = {}, at: PodRecords['@'] = {}): PodRecords => ({ '@': { A, MX, ...at }, ...extra });
const noMxAt = (extra: PodRecords = {}, at: PodRecords['@'] = {}): PodRecords => ({ '@': { A, ...at }, ...extra });

describe('TXT on the pod name ("@")', () => {
  it('is allowed beside A records', () => {
    expect(validateRecords(noMxAt({}, { TXT: ['google-site-verification=abc'] }))).toEqual(ok);
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'replit', value: ' replit-verify=x ' }] })).toEqual({
      ok: true,
      records: { '@': { A, TXT: ['replit-verify=x'] } },
    });
  });
  it('is allowed beside A and approved MX', () => expect(validateRecords(withMxAt({}, { TXT: ['zoho-verification=zb1.zmverify.zoho.com'] }))).toEqual(ok));
  it('is refused beside a CNAME, with the reason', () => {
    expect(TXT_AT_NEEDS_A).toBe("TXT on the pod name needs A records; a CNAME can't have other records beside it.");
    expect(validateRecords({ '@': { CNAME: 'cname.vercel-dns.com', TXT: ['x'] } })).toEqual({ ok: false, error: TXT_AT_NEEDS_A });
    expect(buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'at-other', value: 'x' }] })).toEqual({ ok: false, error: TXT_AT_NEEDS_A });
  });
  it('is refused beside NS', () =>
    expect(validateRecords({ '@': { NS: ['a.example.com', 'b.example.com'], TXT: ['x'] } }, { allowNs: true })).toEqual({
      ok: false,
      error: 'Nameservers replace all other records on a pod.',
    }));
  it(`allows up to ${MAX_AT_TXT} values; ${MAX_AT_TXT + 1} are refused; none is invalid`, () => {
    expect(MAX_AT_TXT).toBe(5);
    const values = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
    expect(validateRecords(noMxAt({}, { TXT: values(5) }))).toEqual(ok);
    expect(validateRecords(noMxAt({}, { TXT: values(6) }))).toEqual({ ok: false, error: 'Use 1 to 5 TXT values on the pod name.' });
    expect(validateRecords(noMxAt({}, { TXT: [] })).ok).toBe(false);
    const txt = values(6).map((value) => ({ preset: 'at-other' as const, value }));
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt }).ok).toBe(false);
  });
  it('each value follows the TXT value rules', () => {
    expect(validateRecords(noMxAt({}, { TXT: ['café'] })).ok).toBe(false);
    expect(validateRecords(noMxAt({}, { TXT: [''] })).ok).toBe(false);
    expect(validateRecords(noMxAt({}, { TXT: [5] } as never))).toEqual({ ok: false, error: 'Invalid records.' });
  });
  it('does not count toward the TXT name limit', () => {
    const subs = Object.fromEntries(['_a', '_b', '_c'].map((k) => [k, { TXT: ['x'] }]));
    expect(validateRecords(noMxAt(subs, { TXT: ['y'] }))).toEqual(ok);
  });
  it('toRecordSets puts the TXT set on the pod name beside the A set', () =>
    expect(toRecordSets('alice', noMxAt({}, { TXT: ['a', 'b'] }))).toEqual([
      { relativeName: 'alice', type: 'A', values: A },
      { relativeName: 'alice', type: 'TXT', values: ['a', 'b'] },
    ]));
});

describe('SPF on the pod name', () => {
  it('needs approved MX', () => {
    expect(validateRecords(noMxAt({}, { TXT: ['v=spf1 include:zoho.com ~all'] }))).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'spf', value: 'v=spf1 -all' }] })).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
    expect(validateRecords(withMxAt({}, { TXT: ['v=spf1 include:zoho.com ~all'] }))).toEqual(ok);
  });
  it('is detected case-insensitively, after trimming, and as the bare version', () => {
    for (const v of ['V=SPF1 -all', 'v=spf1', ' v=spf1 a']) expect(validateRecords(noMxAt({}, { TXT: [v] })), v).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
  });
  it('v=spf10 is not SPF (RFC 7208 §4.5), so it needs no MX', () => {
    expect(validateRecords(noMxAt({}, { TXT: ['v=spf10 a'] }))).toEqual(ok);
    expect(validateRecords(noMxAt({}, { TXT: ['v=spf1x'] }))).toEqual(ok);
  });
  it('at most one SPF value', () =>
    expect(validateRecords(withMxAt({}, { TXT: ['v=spf1 a -all', 'v=spf1 mx -all'] }))).toEqual({ ok: false, error: 'Only one SPF record (v=spf1) is allowed on the pod name.' }));
});

describe('DMARC (_dmarc)', () => {
  const dmarc = (values: string[]) => ({ _dmarc: { TXT: values } });
  it('needs approved MX', () => {
    expect(validateRecords(noMxAt(dmarc(['v=DMARC1; p=none'])))).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
    expect(validateRecords(withMxAt(dmarc(['v=DMARC1; p=none'])))).toEqual(ok);
    expect(validateRecords(withMxAt(dmarc(['v=DMARC1'])))).toEqual(ok);
  });
  it('the value starts with exactly v=DMARC1 (RFC 9989: DMARC1 is case-sensitive)', () => {
    const msg = { ok: false, error: '_dmarc has one TXT value that starts with v=DMARC1.' };
    for (const v of ['v=dmarc1; p=none', 'p=none; v=DMARC1', 'v=DMARC10; p=none', 'hello', 'v=DMARC1x']) expect(validateRecords(withMxAt(dmarc([v]))), v).toEqual(msg);
    expect(validateRecords(withMxAt(dmarc(['v=DMARC1 ; p=reject'])))).toEqual(ok);
  });
  it('exactly one value', () => {
    expect(validateRecords(withMxAt(dmarc(['v=DMARC1; p=none', 'v=DMARC1; p=reject'])))).toEqual({ ok: false, error: '_dmarc has one TXT value that starts with v=DMARC1.' });
    expect(validateRecords(withMxAt(dmarc([]))).ok).toBe(false);
  });
  it('TXT only: A or CNAME at _dmarc is refused', () => {
    expect(validateRecords(withMxAt({ _dmarc: { A } } as never))).toEqual({ ok: false, error: 'Unsupported record type.' });
    expect(validateRecords(withMxAt({ _dmarc: { CNAME: 'dmarc.example.com' } } as never))).toEqual({ ok: false, error: 'Unsupported record type.' });
  });
  it('built from the dmarc preset', () =>
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'dmarc', value: ' v=DMARC1; p=none ' }] }, MX)).toEqual({
      ok: true,
      records: { '@': { A, MX }, _dmarc: { TXT: ['v=DMARC1; p=none'] } },
    }));
  it('a claim (no MX) can never carry it', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'dmarc', value: 'v=DMARC1; p=none' }] })).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX }));
});

describe('DKIM (<selector>._domainkey)', () => {
  const dkim = (sel: string, set: PodRecords[string]) => ({ [`${sel}._domainkey`]: set });
  const BAD_DKIM = { ok: false, error: 'A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.' };
  it('TXT key needs approved MX', () => {
    expect(validateRecords(noMxAt(dkim('s1', { TXT: [DKIM_KEY] })))).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
    expect(validateRecords(withMxAt(dkim('s1', { TXT: [DKIM_KEY] })))).toEqual(ok);
  });
  it.each(['p=abc', 'k=rsa; t=s; p=MIGf', 'h=sha256; k=rsa; p=MIGf;', 'v=DKIM1;p=abc', 'v = DKIM1 ; p = abc', 'p='])('accepts the key %j', (v) =>
    expect(validateRecords(withMxAt(dkim('s1', { TXT: [v] })))).toEqual(ok));
  it.each(['k=rsa; t=s', 'v=DKIM2; p=abc', 'p=abc; v=DKIM1', 'v=dkim1; p=abc', 'hello', 'p=a; p=b', 'k=rsa;; p=a', '=x; p=a'])('refuses the key %j', (v) =>
    expect(validateRecords(withMxAt(dkim('s1', { TXT: [v] })))).toEqual(BAD_DKIM));
  it('one TXT value only', () => expect(validateRecords(withMxAt(dkim('s1', { TXT: ['p=a', 'p=b'] })))).toEqual(BAD_DKIM));
  it('or a CNAME to a host outside podu.dev', () => {
    const target = 'selector1-alice-podu-dev._domainkey.contoso.n-v1.dkim.mail.microsoft';
    expect(validateRecords(withMxAt(dkim('selector1', { CNAME: target })))).toEqual(ok);
    expect(validateRecords(withMxAt(dkim('tok1', { CNAME: 'tok1.dkim.amazonses.com' })))).toEqual(ok);
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'x.podu.dev' })))).toEqual({ ok: false, error: "A pod can't point at another podu.dev address." });
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'Tok1.dkim.amazonses.com' }))).ok).toBe(false);
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'localhost' }))).ok).toBe(false);
  });
  it('a DKIM CNAME target may hold underscore labels (Microsoft 365), never as the last label; a pod CNAME may not', () => {
    expect(validateRecords(withMxAt(dkim('selector1', { CNAME: 'selector1-alice-podu-dev._domainkey.contoso.onmicrosoft.com' })))).toEqual(ok);
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'a.example._com' }))).ok).toBe(false);
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'a.__x.example.com' }))).ok).toBe(false);
    expect(validateRecords(withMxAt(dkim('s1', { CNAME: 'x._domainkey.podu.dev' })))).toEqual({ ok: false, error: "A pod can't point at another podu.dev address." });
    expect(validateRecords({ '@': { CNAME: 'x._domainkey.example.com' } }).ok).toBe(false);
  });
  it('not both a TXT and a CNAME, and not neither', () => {
    expect(validateRecords(withMxAt(dkim('s1', { TXT: ['p=a'], CNAME: 'a.example.com' })))).toEqual(BAD_DKIM);
    expect(validateRecords(withMxAt(dkim('s1', {})))).toEqual(BAD_DKIM);
  });
  it('CNAME DKIM needs approved MX too', () =>
    expect(validateRecords(noMxAt(dkim('s1', { CNAME: 'tok1.dkim.amazonses.com' })))).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX }));
  it('A or MX at a DKIM name is refused', () => expect(validateRecords(withMxAt(dkim('s1', { A } as never)))).toEqual({ ok: false, error: 'Unsupported record type.' }));
  it(`at most ${MAX_DKIM} selectors`, () => {
    expect(MAX_DKIM).toBe(3);
    const three = Object.assign({}, ...['a', 'b', 'c'].map((s) => dkim(s, { TXT: ['p=x'] })));
    expect(validateRecords(withMxAt(three))).toEqual(ok);
    expect(validateRecords(withMxAt({ ...three, ...dkim('d', { TXT: ['p=x'] }) }))).toEqual({ ok: false, error: 'A pod can have at most 3 DKIM selectors.' });
  });
  it('email-auth names do not count toward the TXT name limit', () => {
    const subs = {
      ...Object.fromEntries(['_a', '_b', '_c', '_d', '_e'].map((k) => [k, { TXT: ['x'] }])),
      _dmarc: { TXT: ['v=DMARC1; p=none'] },
      ...dkim('a', { TXT: ['p=x'] }),
      ...dkim('b', { CNAME: 'b.dkim.amazonses.com' }),
      ...dkim('c', { TXT: ['p=y'] }),
    };
    expect(validateRecords(withMxAt(subs, { TXT: ['v=spf1 mx -all'] }))).toEqual(ok);
    expect(validateRecords(withMxAt({ ...subs, _f: { TXT: ['x'] } }))).toEqual({ ok: false, error: `A pod can have at most ${MAX_TXT_NAMES} TXT names.` });
  });
  it('builds TXT keys from txt and CNAME keys from dkimCname, canonicalising the CNAME target', () =>
    expect(
      buildEditRecords(
        {
          host: 'server',
          target: '8.8.8.8',
          txt: [{ preset: 'dkim', selector: 's1', value: ' p=abc ' }],
          dkimCname: [{ selector: 'selector1', target: 'Tok1.DKIM.amazonses.com.' }],
        },
        MX,
      ),
    ).toEqual({ ok: true, records: { '@': { A, MX }, 's1._domainkey': { TXT: ['p=abc'] }, 'selector1._domainkey': { CNAME: 'tok1.dkim.amazonses.com' } } }));
  it('a selector used twice (TXT and CNAME) is refused', () =>
    expect(
      buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'dkim', selector: 's1', value: 'p=a' }], dkimCname: [{ selector: 's1', target: 'a.example.com' }] }, MX),
    ).toEqual(BAD_DKIM));
  it.each(['', '_s1', 's1.x', 'S1', 'tok1', 'zmail', '*', 'a'.repeat(64)])('a CNAME selector %j outside the list is refused', (selector) =>
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', dkimCname: [{ selector: selector as never, target: 'a.example.com' }] }, MX)).toEqual({
      ok: false,
      error: PICK_SELECTOR,
    }));
  it('toRecordSets writes a CNAME at <selector>._domainkey.<pod>', () =>
    expect(toRecordSets('alice', withMxAt(dkim('s1', { CNAME: 'a.example.com' })))).toContainEqual({ relativeName: 's1._domainkey.alice', type: 'CNAME', values: ['a.example.com'] }));
});

describe('the same value twice at one name (multi-value presets)', () => {
  const ACME = 'A'.repeat(43);
  it('is refused with a clear error, on the pod name and on a sub-name, pointed or reserved', () => {
    expect(DUPLICATE_VALUE).toBe('That value is already there.');
    const twice = [{ preset: 'search-console' as const, value: 'google-site-verification=abc' }, { preset: 'search-console' as const, value: ' google-site-verification=abc ' }];
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: twice })).toEqual({ ok: false, error: DUPLICATE_VALUE });
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'acme', value: ACME }, { preset: 'acme', value: ACME }] })).toEqual({ ok: false, error: DUPLICATE_VALUE });
    expect(buildUnpointedRecords({ txt: [{ preset: 'acme', value: ACME }, { preset: 'acme', value: ACME }] })).toEqual({ ok: false, error: DUPLICATE_VALUE });
  });
  it('two presets that write the same value at the same name count as the same record', () =>
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'replit', value: 'replit-verify=x' }, { preset: 'at-other', value: 'replit-verify=x' }] })).toEqual({ ok: false, error: DUPLICATE_VALUE }));
  it('different values, or the same value at different names, are fine; TXT case is data', () => {
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'acme', value: ACME }, { preset: 'acme', value: 'a'.repeat(43) }] }).ok).toBe(true);
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'search-console', value: 'google-site-verification=abc' }, { preset: 'search-console', value: 'google-site-verification=abd' }] }).ok).toBe(true);
  });
});

describe('sub-names that stay refused', () => {
  const NAME_MSG = { ok: false, error: 'TXT names must start with an underscore, like _atproto.' };
  it.each(['mail', 'www', '*', 'a.b', '_x._y', 'x._domainkey.y', '*._domainkey', '_x._domainkey', 'a.b._domainkey', '_x.alice'])('refuses %j even with approved MX', (k) =>
    expect(validateRecords(withMxAt({ [k]: { TXT: ['p=x'] } }))).toEqual(NAME_MSG));
  it('_domainkey on its own is refused, pointing at the DKIM shape', () =>
    expect(validateRecords(withMxAt({ _domainkey: { TXT: ['p=x'] } }))).toEqual({ ok: false, error: 'DKIM records go on <selector>._domainkey, like s1._domainkey.' }));
  it('_dmarc and _domainkey are not general TXT names (no MX: refused)', () => {
    expect(validateRecords(noMxAt({ _dmarc: { TXT: ['anything'] } })).ok).toBe(false);
    expect(validateRecords(noMxAt({ _domainkey: { TXT: ['anything'] } })).ok).toBe(false);
  });
  it('upper-case or trailing-dot names stored as-is are refused (stored names are canonical)', () => {
    expect(validateRecords(withMxAt({ _DMARC: { TXT: ['v=DMARC1'] } })).ok).toBe(false);
    expect(validateRecords(withMxAt({ 'S1._domainkey': { TXT: ['p=x'] } })).ok).toBe(false);
    expect(validateRecords(noMxAt({ '_x.': { TXT: ['x'] } })).ok).toBe(false);
  });
});

describe('long TXT values', () => {
  it(`one value is up to ${TXT_VALUE_MAX} printable ASCII characters`, () => {
    expect(TXT_VALUE_MAX).toBe(2048);
    expect(validateTxtValue('a'.repeat(2048))).toEqual(ok);
    expect(validateTxtValue('a'.repeat(2049))).toEqual({ ok: false, error: 'A TXT value must be 1–2048 characters.' });
  });
  it('a 2048-character DKIM key passes, 2049 does not', () => {
    const key = (n: number) => 'p=' + 'A'.repeat(n - 2);
    expect(validateRecords(withMxAt({ 's1._domainkey': { TXT: [key(2048)] } }))).toEqual(ok);
    expect(validateRecords(withMxAt({ 's1._domainkey': { TXT: [key(2049)] } })).ok).toBe(false);
    expect(validateRecords(noMxAt({ _x: { TXT: ['a'.repeat(2049)] } })).ok).toBe(false);
  });
});

describe('total TXT characters at one name (Azure: 4,096 per TXT record set)', () => {
  const TOO_MANY = { ok: false, error: 'The TXT values on one name can total at most 4000 characters.' };
  const values = (total: number) => ['a'.repeat(2000), 'b'.repeat(total - 2000)];
  it('the cap is 4000', () => expect(TXT_SET_CHARS_MAX).toBe(4000));
  it('on "@": 4000 ok, 4001 refused', () => {
    expect(validateRecords(noMxAt({}, { TXT: values(4000) }))).toEqual(ok);
    expect(validateRecords(noMxAt({}, { TXT: values(4001) }))).toEqual(TOO_MANY);
    const txt = values(4001).map((value) => ({ preset: 'at-other' as const, value }));
    expect(buildRecords({ host: 'server', target: '8.8.8.8', txt })).toEqual(TOO_MANY);
  });
  it('on a _x name: 4000 ok, 4001 refused', () => {
    expect(validateRecords(noMxAt({ _x: { TXT: values(4000) } }))).toEqual(ok);
    expect(validateRecords(noMxAt({ _x: { TXT: values(4001) } }))).toEqual(TOO_MANY);
  });
  it('counts each name on its own', () =>
    expect(validateRecords(noMxAt({ _x: { TXT: values(4000) }, _y: { TXT: values(4000) } }, { TXT: values(4000) }))).toEqual(ok));
});

describe('removing MX removes email-auth', () => {
  const full: PodRecords = {
    '@': { A, MX, TXT: ['v=spf1 mx -all', 'google-site-verification=abc'] },
    _dmarc: { TXT: ['v=DMARC1; p=none'] },
    's1._domainkey': { TXT: ['p=abc'] },
    'selector1._domainkey': { CNAME: 'tok1.dkim.amazonses.com' },
    _atproto: { TXT: ['did=did:plc:x'] },
  };
  const stripped = { '@': { A, TXT: ['google-site-verification=abc'] }, _atproto: { TXT: ['did=did:plc:x'] } };
  it('withoutEmailAuth drops SPF, _dmarc and every DKIM name, keeping the rest', () => {
    expect(withoutEmailAuth(full)).toEqual({ ...stripped, '@': { A, MX, TXT: ['google-site-verification=abc'] } });
    expect(full['@'].TXT).toHaveLength(2); // the input is left as it is
  });
  it('withoutEmailAuth drops an emptied TXT on "@"', () =>
    expect(withoutEmailAuth({ '@': { A, MX, TXT: ['v=spf1 -all'] } })).toEqual({ '@': { A, MX } }));
  it('an owner edit with mx: [] drops email-auth in the same write', () => {
    const txt: TxtEntry[] = [
      { preset: 'spf', value: 'v=spf1 mx -all' },
      { preset: 'search-console', value: 'google-site-verification=abc' },
      { preset: 'dmarc', value: 'v=DMARC1; p=none' },
      { preset: 'dkim', selector: 's1', value: 'p=abc' },
      { preset: 'atproto', value: 'did=did:plc:x' },
    ];
    const dkimCname = [{ selector: 'selector1' as const, target: 'tok1.dkim.amazonses.com' }];
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt, dkimCname }, MX)).toEqual({ ok: true, records: full });
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt, dkimCname, mx: [] }, MX)).toEqual({ ok: true, records: stripped });
  });
  it('a pod without MX that sends email-auth with mx: [] is still refused (nothing to remove)', () =>
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'dmarc', value: 'v=DMARC1' }], mx: [] }, [])).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX }));
});

describe('moving a pod with TXT on its name to a CNAME host', () => {
  it('is refused until those TXT values are removed', () => {
    expect(TXT_SWITCH).toBe(`Remove the TXT records on the pod name first: ${TXT_AT_NEEDS_A}`);
    const txt: TxtEntry[] = [{ preset: 'search-console', value: 'google-site-verification=abc' }, { preset: 'atproto', value: 'did=did:plc:y' }];
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, [])).toEqual({ ok: false, error: TXT_SWITCH });
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: txt.slice(1) }, [])).toEqual({
      ok: true,
      records: { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: ['did=did:plc:y'] } },
    });
  });
  it('kept MX is reported first (MX_SWITCH)', () =>
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [{ preset: 'at-other', value: 'x' }] }, MX)).toEqual({ ok: false, error: MX_SWITCH }));
  it('removing MX in the same edit drops SPF; other TXT on the name still blocks the move', () => {
    const spfOnly: TxtEntry[] = [{ preset: 'spf', value: 'v=spf1 mx -all' }];
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: spfOnly, mx: [] }, MX)).toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
    const both: TxtEntry[] = [...spfOnly, { preset: 'at-other', value: 'x' }];
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: both, mx: [] }, MX)).toEqual({ ok: false, error: TXT_SWITCH });
  });
});
