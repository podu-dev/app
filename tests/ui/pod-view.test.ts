import { describe, expect, it } from 'vitest';
import { buildEditRecords, type PodRecords } from '@/lib/pods/records';
import { txtRows } from '@/lib/pods/txt-presets';
import { currentDkimCname, currentEdit, currentMx, currentTxt, hasEmailAuth, isEmailAuthTxt, txtItemOf, withoutEmailAuthKeep } from '@/app/(dash)/pods/[name]/_components/pod-view';

/** A pod as My Pods gets it: its records and their TXT rows with presets. */
const asPod = (records: PodRecords) => ({ records, txt: txtRows(records, 'alice') });

// Validation needs a public address, so the A record is a public resolver's (documentation addresses are refused).
/** A pod with every record kind a user can hold: A, MX, TXT on the name (plain and SPF), _x, _dmarc, DKIM TXT and CNAME. */
const FULL: PodRecords = {
  '@': {
    A: ['8.8.8.8'],
    MX: [{ priority: 10, host: 'mx.example.com' }],
    TXT: ['google-site-verification=abc', 'v=spf1 include:example.com ~all'],
  },
  _atproto: { TXT: ['did=did:plc:abc'] },
  _dmarc: { TXT: ['v=DMARC1; p=none'] },
  's1._domainkey': { TXT: ['v=DKIM1; k=rsa; p=MIGf'] },
  's2._domainkey': { CNAME: 's2.dkim.example.net' },
};

describe('pod-view: the edit form round-trips every stored record kind', () => {
  it('currentTxt keeps TXT on the pod name and the email-auth names, as presets', () => {
    expect(currentTxt(txtRows(FULL, 'alice'))).toEqual([
      { preset: 'search-console', value: 'google-site-verification=abc' },
      { preset: 'spf', value: 'v=spf1 include:example.com ~all' },
      { preset: 'atproto', value: 'did=did:plc:abc' },
      { preset: 'dmarc', value: 'v=DMARC1; p=none' },
      { preset: 'dkim', selector: 's1', value: 'v=DKIM1; k=rsa; p=MIGf' },
    ]);
  });

  it('a stored row no preset makes is left out (it can no longer be sent)', () =>
    expect(currentTxt([{ preset: null, name: '_legacy', value: 'x' }, { preset: 'discord', name: '_discord', value: 'dh=1' }])).toEqual([{ preset: 'discord', value: 'dh=1' }]));

  it('an identical value stored twice at one name is listed once (an edit sends it once; the API refuses copies)', () =>
    expect(
      currentTxt([
        { preset: 'acme', name: '_acme-challenge', value: 'v1' },
        { preset: 'acme', name: '_acme-challenge', value: 'v1' },
        { preset: 'acme', name: '_acme-challenge', value: 'V1' },
      ]),
    ).toEqual([
      { preset: 'acme', value: 'v1' },
      { preset: 'acme', value: 'V1' },
    ]));

  it('currentDkimCname lists DKIM keys published as a CNAME on a listed selector', () => {
    expect(currentDkimCname(FULL)).toEqual([{ selector: 's2', target: 's2.dkim.example.net' }]);
    expect(currentDkimCname({ '@': { CNAME: 'x.vercel-dns.com' } })).toEqual([]);
    expect(currentDkimCname({ '@': { A: ['8.8.8.8'] }, 'tok1._domainkey': { CNAME: 'a.example.net' } })).toEqual([]);
  });

  it('an edit with no changes builds exactly the stored records', () => {
    const edit = currentEdit(asPod(FULL));
    const built = buildEditRecords({ host: 'server', target: '8.8.8.8', ...edit }, currentMx(FULL), { login: 'alice', podName: 'alice' });
    expect(built).toEqual({ ok: true, records: FULL });
  });

  it('GitHub Pages round-trips with the login', () => {
    const records: PodRecords = { '@': { CNAME: 'alice.github.io' }, '_github-pages-challenge-alice': { TXT: ['abc'] } };
    const edit = currentEdit(asPod(records));
    expect(edit).toEqual({ txt: [{ preset: 'ghpages', value: 'abc' }] });
    expect(buildEditRecords({ host: 'ghpages', target: 'alice.github.io', ...edit }, [], { login: 'Alice', podName: 'alice' })).toEqual({ ok: true, records });
  });

  it('currentEdit leaves dkimCname out when there is none, so the body stays as before', () => {
    expect(currentEdit(asPod({ '@': { CNAME: 'x.vercel-dns.com' }, _discord: { TXT: ['dh=a'] } }))).toEqual({ txt: [{ preset: 'discord', value: 'dh=a' }] });
  });

  it('hasEmailAuth is true for SPF, _dmarc or any DKIM name', () => {
    expect(hasEmailAuth(asPod(FULL))).toBe(true);
    expect(hasEmailAuth(asPod({ '@': { A: ['203.0.113.10'], TXT: ['v=spf1 -all'] } }))).toBe(true);
    expect(hasEmailAuth(asPod({ '@': { A: ['203.0.113.10'] }, 's1._domainkey': { CNAME: 'a.example.net' } }))).toBe(true);
    expect(hasEmailAuth(asPod({ '@': { A: ['203.0.113.10'], TXT: ['hello'] }, _discord: { TXT: ['dh=a'] } }))).toBe(false);
  });

  it('custom rows go back with their name; the edit rebuilds the same records', () => {
    const records: PodRecords = {
      '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'mx.example.com' }], TXT: ['hello=1'] },
      _myservice: { TXT: ['token=1'] },
      '_mta-sts': { TXT: ['v=STSv1; id=1'] },
      _atproto: { TXT: ['did=did:plc:abc', 'did=did:plc:two'] },
    };
    const edit = currentEdit(asPod(records));
    expect(edit.txt).toEqual([
      { preset: 'at-other', value: 'hello=1' },
      { preset: 'custom', name: '_myservice', value: 'token=1' },
      { preset: 'custom', name: '_mta-sts', value: 'v=STSv1; id=1' },
      { preset: 'atproto', value: 'did=did:plc:abc' },
      { preset: 'custom', name: '_atproto', value: 'did=did:plc:two' },
    ]);
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', ...edit }, currentMx(records), { login: 'alice', podName: 'alice' })).toEqual({ ok: true, records });
    expect(txtItemOf({ preset: 'custom', name: '_x', value: 'v' })).toEqual({ preset: 'custom', name: '_x', value: 'v' });
    expect(txtItemOf({ preset: null, name: '_psl', value: 'v' })).toBeNull();
  });

  it('custom mail-policy records count as email records and go with MX; the email form keeps them (not its own)', () => {
    const records: PodRecords = { '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'mx.example.com' }] }, '_mta-sts': { TXT: ['v=STSv1; id=1'] }, _myservice: { TXT: ['token=1'] } };
    expect(hasEmailAuth(asPod(records))).toBe(true);
    expect(withoutEmailAuthKeep(currentEdit(asPod(records)))).toEqual({ txt: [{ preset: 'custom', name: '_myservice', value: 'token=1' }] });
    expect(isEmailAuthTxt({ preset: 'custom' })).toBe(false);
    expect(hasEmailAuth(asPod({ '@': { A: ['8.8.8.8'] }, _myservice: { TXT: ['token=1'] } }))).toBe(false);
  });

  it('withoutEmailAuthKeep drops SPF, DMARC, DKIM and the DKIM CNAMEs', () =>
    expect(withoutEmailAuthKeep(currentEdit(asPod(FULL)))).toEqual({
      txt: [
        { preset: 'search-console', value: 'google-site-verification=abc' },
        { preset: 'atproto', value: 'did=did:plc:abc' },
      ],
    }));
});
