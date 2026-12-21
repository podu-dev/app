import { describe, expect, it } from 'vitest';
import {
  AT_LABEL,
  atPresetFor,
  DKIM_SELECTORS,
  GHPAGES_NEEDS_GITHUB,
  PICK_PRESET,
  PICK_SELECTOR,
  presetForRecord,
  presetsFor,
  SELECTOR_ONLY_DKIM,
  SHARED_VERIFY_PRESETS,
  TXT_PRESET_IDS,
  TXT_PRESETS,
  txtPreset,
  type TxtPresetId,
} from '@/lib/pods/txt-presets';
import {
  buildEditRecords,
  buildRecords,
  buildUnpointedRecords,
  EMAIL_AUTH_NEEDS_MX,
  MAX_AT_TXT,
  MAX_DKIM,
  MAX_TXT_NAMES,
  presetNeedsA,
  TXT_AT_NEEDS_A,
  TXT_AT_NEEDS_POINT,
  TXT_LABEL_RE,
  TXT_SWITCH,
  type TxtEntry,
} from '@/lib/pods/records';
import { guideBySlug } from '@/content/site/guides/hosts';

const CTX = { login: 'Alice-Dev', podName: 'alice' };
const A = ['8.8.8.8'];
const MX = [{ priority: 10, host: 'mx.example.com' }];
const server = (txt: TxtEntry[]) => buildRecords({ host: 'server', target: '8.8.8.8', txt }, { ctx: CTX });
const cname = (txt: TxtEntry[]) => buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, { ctx: CTX });
const withMx = (txt: TxtEntry[]) => buildEditRecords({ host: 'server', target: '8.8.8.8', txt }, MX, CTX);
const reserved = (txt: TxtEntry[]) => buildUnpointedRecords({ txt }, CTX);
const fail = (error: string) => ({ ok: false, error });

/** A value each preset accepts. */
const GOOD: Record<TxtPresetId, string> = {
  atproto: 'did=did:plc:abc123',
  discord: 'dh=0123abcdef',
  ghpages: 'a1b2c3d4e5',
  railway: 'railway-verify=abc123',
  codeberg: 'https://codeberg.org/alice/pages.git',
  gitlab: 'gitlab-pages-verification-code=abc123',
  fly: 'app-123',
  acme: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234',
  'search-console': 'google-site-verification=abc',
  replit: 'replit-verify=abc',
  zoho: 'zoho-verification=zb1.zmverify.zoho.com',
  'at-other': 'some-service=abc',
  custom: 'any-service=abc',
  spf: 'v=spf1 include:zoho.com ~all',
  dmarc: 'v=DMARC1; p=none',
  dkim: 'v=DKIM1; k=rsa; p=MIGf',
};

describe('the preset registry', () => {
  it('has the presets in a fixed order, each with a title, group, hint and parser', () => {
    expect(TXT_PRESETS.map((p) => p.id)).toEqual([...TXT_PRESET_IDS]);
    expect(TXT_PRESET_IDS).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'fly', 'acme', 'search-console', 'replit', 'zoho', 'at-other', 'custom', 'spf', 'dmarc', 'dkim']);
    for (const p of TXT_PRESETS) expect(p.title && p.valueHint, p.id).toBeTruthy();
    expect(TXT_PRESETS.filter((p) => p.group === 'email').map((p) => p.id)).toEqual(['spf', 'dmarc', 'dkim']);
  });

  it('no GitHub organisation preset', () => expect(TXT_PRESET_IDS).not.toContain('github-org' as never));

  it('every name is fixed, from the login (GitHub Pages, lower case) or from the selector list (DKIM); only custom takes a typed name', () => {
    const names = Object.fromEntries(TXT_PRESETS.map((p) => [p.id, p.name({ login: 'Alice-Dev', selector: 's1' })]));
    expect(names).toEqual({
      atproto: '_atproto',
      discord: '_discord',
      ghpages: '_github-pages-challenge-alice-dev',
      railway: '_railway-verify',
      codeberg: '_git-pages-repository',
      gitlab: '_gitlab-pages-verification-code',
      fly: '_fly-ownership',
      acme: '_acme-challenge',
      'search-console': '@',
      replit: '@',
      zoho: '@',
      'at-other': '@',
      custom: '',
      spf: '@',
      dmarc: '_dmarc',
      dkim: 's1._domainkey',
    });
    expect(txtPreset('custom')!.name({ login: 'alice', name: '_myservice' })).toBe('_myservice');
    for (const p of TXT_PRESETS.filter((x) => x.where === 'sub' && x.group === 'verify')) expect(p.name({ login: 'a'.repeat(39) }), p.id).toMatch(TXT_LABEL_RE);
  });

  it('where and needs: the pod-name presets and Fly.io need A records; email presets need MX', () => {
    const needs = Object.fromEntries(TXT_PRESETS.map((p) => [p.id, `${p.where}/${p.needs}`]));
    expect(needs).toEqual({
      atproto: 'sub/any',
      discord: 'sub/any',
      ghpages: 'sub/any',
      railway: 'sub/any',
      codeberg: 'sub/any',
      gitlab: 'sub/any',
      fly: 'sub/a',
      acme: 'sub/any',
      'search-console': 'at/a',
      replit: 'at/a',
      zoho: 'at/a',
      'at-other': 'at/a',
      custom: 'custom/any',
      spf: 'at/mx',
      dmarc: 'sub/mx',
      dkim: 'sub/mx',
    });
  });

  it('the DKIM selectors are the fixed list', () => expect([...DKIM_SELECTORS]).toEqual(['selector1', 'selector2', 'google', 's1', 's2', 'k1', 'resend', 'zoho', 'mail']));

  it('names and value examples match the guides', () => {
    const txt = (slug: string) => guideBySlug(slug)!.records.find((r) => r.type === 'TXT')!;
    for (const [id, slug] of [['atproto', 'bluesky'], ['discord', 'discord'], ['railway', 'railway'], ['codeberg', 'codeberg-pages'], ['gitlab', 'gitlab-pages'], ['ghpages', 'github-pages']] as const) {
      const p = txtPreset(id)!;
      expect(p.guide, id).toBe(slug);
      expect(p.name({ login: 'alice' }), id).toBe(txt(slug).name);
      expect(p.parse(txt(slug).value, { podName: 'alice' }), id).toEqual({ ok: true, value: txt(slug).value });
    }
    for (const [id, slug] of [['search-console', 'search-console-domain'], ['replit', 'replit'], ['zoho', 'zoho-mail']] as const) {
      const value = guideBySlug(slug)!.records.find((r) => r.type === 'TXT' && r.name === AT_LABEL && !r.value.startsWith('v=spf1'))!.value;
      expect(txtPreset(id)!.parse(value, { podName: 'alice' }).ok, id).toBe(true);
    }
  });

  it('the shared _vercel set is listed for the picker, on its own path', () =>
    expect(SHARED_VERIFY_PRESETS).toEqual([{ id: 'vercel-shared', sharedId: 'vercel', title: 'Vercel', name: '_vercel.podu.dev', valueHint: 'The value Vercel shows' }]));
});

describe('value checks per preset (exact messages)', () => {
  const parse = (id: TxtPresetId, v: string) => txtPreset(id)!.parse(v, { podName: 'alice' });

  it.each(Object.entries(GOOD))('%s accepts its value, trimmed', (id, v) => expect(parse(id as TxtPresetId, `  ${v} `)).toEqual({ ok: true, value: v }));

  it.each([
    ['atproto', 'did:plc:abc', 'A Bluesky value starts with did=did:plc: or did=did:web:, like did=did:plc:abc123.'],
    ['atproto', 'did=did:key:abc', 'A Bluesky value starts with did=did:plc: or did=did:web:, like did=did:plc:abc123.'],
    ['discord', 'dh=xyz', 'A Discord value is dh= followed by digits and letters a–f, like dh=0123abcd.'],
    ['discord', '0123abcd', 'A Discord value is dh= followed by digits and letters a–f, like dh=0123abcd.'],
    ['ghpages', 'abc def', 'Paste the value GitHub shows, without spaces.'],
    ['railway', 'abc123', 'A Railway value starts with railway-verify=, like railway-verify=abc123.'],
    ['railway', 'railway-verify=', 'A Railway value starts with railway-verify=, like railway-verify=abc123.'],
    ['codeberg', 'https://codeberg.org/alice/pages', 'Use the HTTPS clone address of your Codeberg repository, like https://codeberg.org/alice/pages.git.'],
    ['codeberg', 'https://github.com/alice/pages.git', 'Use the HTTPS clone address of your Codeberg repository, like https://codeberg.org/alice/pages.git.'],
    ['codeberg', 'http://codeberg.org/alice/pages.git', 'Use the HTTPS clone address of your Codeberg repository, like https://codeberg.org/alice/pages.git.'],
    ['gitlab', 'abc123', 'A GitLab value starts with gitlab-pages-verification-code=, like gitlab-pages-verification-code=abc123.'],
    ['gitlab', 'gitlab-pages-verification-code=', 'A GitLab value starts with gitlab-pages-verification-code=, like gitlab-pages-verification-code=abc123.'],
    ['search-console', 'abc', 'A Google value starts with google-site-verification=, like google-site-verification=abc123.'],
    ['replit', 'abc', 'A Replit value starts with replit-verify=, like replit-verify=abc123.'],
    ['zoho', 'abc', 'A Zoho value starts with zoho-verification=, like zoho-verification=zb12345678.zmverify.zoho.com.'],
    ['at-other', 'v=spf1 -all', 'For an SPF record, pick SPF (email).'],
    ['spf', 'include:zoho.com', 'An SPF record starts with v=spf1.'],
    ['dmarc', 'p=none', '_dmarc has one TXT value that starts with v=DMARC1.'],
    ['dkim', 'not a key', 'A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.'],
  ])('%s refuses %j', (id, v, msg) => expect(parse(id as TxtPresetId, v)).toEqual(fail(msg)));

  it('every preset keeps the common value rules (printable ASCII, 1–2048 characters)', () => {
    for (const p of TXT_PRESETS) {
      expect(p.parse('', { podName: 'alice' }), p.id).toEqual(fail('A TXT value must be 1–2048 characters.'));
      expect(p.parse('café', { podName: 'alice' }).ok, p.id).toBe(false);
    }
    expect(parse('fly', 'a'.repeat(2049))).toEqual(fail('A TXT value must be 1–2048 characters.'));
  });

  it('prefix checks ignore case, the rest of the value is kept as pasted', () => {
    expect(parse('search-console', 'Google-Site-Verification=AbC')).toEqual({ ok: true, value: 'Google-Site-Verification=AbC' });
    expect(parse('atproto', 'did=did:web:alice.podu.dev')).toEqual({ ok: true, value: 'did=did:web:alice.podu.dev' });
  });
});

describe('Let’s Encrypt DNS-01 (acme)', () => {
  const V1 = GOOD.acme;
  const V2 = 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrq_-98765';
  const parse = (v: string) => txtPreset('acme')!.parse(v, { podName: 'alice' });

  it('is a fixed _acme-challenge name in the verify group, with its title', () => {
    const p = txtPreset('acme')!;
    expect(p).toMatchObject({ title: 'Let’s Encrypt DNS-01 (_acme-challenge)', group: 'verify', where: 'sub', needs: 'any', multi: true });
    expect(p.name({ login: 'anyone' })).toBe('_acme-challenge');
    expect('_acme-challenge').toMatch(TXT_LABEL_RE);
  });

  it('accepts exactly 43 base64url characters, and refuses anything else with one message', () => {
    expect(V2).toHaveLength(43);
    expect(parse(` ${V1} `)).toEqual({ ok: true, value: V1 });
    for (const bad of [V1.slice(1), `${V1}a`, `${V1.slice(1)}=`, `${V1.slice(1)}+`, `${V1.slice(1)}/`, `${V1.slice(0, 20)} ${V1.slice(21)}`, 'x']) {
      expect(parse(bad), bad).toEqual({ ok: false, error: 'Paste the TXT value your ACME client shows (43 characters).' });
    }
  });

  it('holds several values (a certificate for the pod plus another order) on CNAME, A and reserved pods', () => {
    const two: TxtEntry[] = [{ preset: 'acme', value: V1 }, { preset: 'acme', value: V2 }];
    expect(cname(two)).toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' }, '_acme-challenge': { TXT: [V1, V2] } } });
    expect(server(two)).toEqual({ ok: true, records: { '@': { A }, '_acme-challenge': { TXT: [V1, V2] } } });
    expect(reserved(two)).toEqual({ ok: true, records: { '_acme-challenge': { TXT: [V1, V2] } } });
  });

  it('reads a stored value back as the acme preset; a malformed one reads as a custom record', () => {
    expect(presetForRecord('_acme-challenge', V1, 'alice')).toEqual({ preset: 'acme' });
    expect(presetForRecord('_acme-challenge', 'not-a-digest', 'alice')).toEqual({ preset: 'custom', name: '_acme-challenge' });
  });
});

describe('building records from presets', () => {
  it('maps presets to names; GitHub Pages uses the login in lower case', () =>
    expect(cname([{ preset: 'atproto', value: GOOD.atproto }, { preset: 'ghpages', value: GOOD.ghpages }])).toEqual({
      ok: true,
      records: { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: [GOOD.atproto] }, '_github-pages-challenge-alice-dev': { TXT: [GOOD.ghpages] } },
    }));

  it('an unknown preset is refused', () => expect(server([{ preset: 'github-org' as TxtPresetId, value: 'x' }])).toEqual(fail(PICK_PRESET)));

  it('a label key never names the record (TypeScript aside, it is ignored and the preset is required)', () =>
    expect(server([{ label: '_evil', value: 'x' } as never])).toEqual(fail(PICK_PRESET)));

  it('the per-preset value error comes back from buildRecords', () =>
    expect(cname([{ preset: 'discord', value: 'nope' }])).toEqual(fail('A Discord value is dh= followed by digits and letters a–f, like dh=0123abcd.')));

  it('a single-value preset twice is refused with a clear message', () => {
    expect(cname([{ preset: 'atproto', value: GOOD.atproto }, { preset: 'atproto', value: 'did=did:plc:other' }])).toEqual(fail('Only one Bluesky handle record is allowed on a pod.'));
    expect(withMx([{ preset: 'spf', value: 'v=spf1 a -all' }, { preset: 'spf', value: 'v=spf1 mx -all' }])).toEqual(fail('Only one SPF (email) record is allowed on a pod.'));
    expect(withMx([{ preset: 'dkim', selector: 's1', value: 'p=a' }, { preset: 'dkim', selector: 's1', value: 'p=b' }])).toEqual(fail('s1._domainkey already has a DKIM key.'));
  });

  it('pod-name presets may hold several values, up to MAX_AT_TXT', () => {
    const at = (n: number) => Array.from({ length: n }, (_, i): TxtEntry => ({ preset: 'at-other', value: `v${i}` }));
    expect(server(at(MAX_AT_TXT))).toMatchObject({ ok: true });
    expect(server(at(MAX_AT_TXT + 1))).toEqual(fail('Use 1 to 5 TXT values on the pod name.'));
    expect(server([{ preset: 'search-console', value: 'google-site-verification=a' }, { preset: 'search-console', value: 'google-site-verification=b' }])).toMatchObject({ ok: true });
  });

  it(`at most ${MAX_TXT_NAMES} TXT names under the pod`, () => {
    const six: TxtEntry[] = (['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'acme'] as const).map((preset) => ({ preset, value: GOOD[preset] }));
    expect(cname(six.slice(0, 5))).toMatchObject({ ok: true });
    expect(cname(six)).toEqual(fail(`A pod can have at most ${MAX_TXT_NAMES} TXT names.`));
  });

  it(`at most ${MAX_DKIM} DKIM selectors (TXT and CNAME together)`, () => {
    const keys = (sels: readonly (typeof DKIM_SELECTORS)[number][]) => sels.map((selector): TxtEntry => ({ preset: 'dkim', selector, value: 'p=x' }));
    expect(withMx(keys(['s1', 's2', 'k1']))).toMatchObject({ ok: true });
    expect(withMx(keys(['s1', 's2', 'k1', 'mail']))).toEqual(fail(`A pod can have at most ${MAX_DKIM} DKIM selectors.`));
    expect(
      buildEditRecords({ host: 'server', target: '8.8.8.8', txt: keys(['s1', 's2', 'k1']), dkimCname: [{ selector: 'selector1', target: 'a.example.com' }] }, MX, CTX),
    ).toEqual(fail(`A pod can have at most ${MAX_DKIM} DKIM selectors.`));
  });

  it('a DKIM selector outside the list is refused, on a TXT key and on a CNAME; a missing one too', () => {
    expect(withMx([{ preset: 'dkim', selector: 'zmail' as never, value: 'p=x' }])).toEqual(fail(PICK_SELECTOR));
    expect(withMx([{ preset: 'dkim', value: 'p=x' }])).toEqual(fail(PICK_SELECTOR));
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', dkimCname: [{ selector: 'tok1' as never, target: 'tok1.dkim.amazonses.com' }] }, MX, CTX)).toEqual(fail(PICK_SELECTOR));
    expect(withMx([{ preset: 'dkim', selector: 'google', value: 'p=x' }])).toEqual({ ok: true, records: { '@': { A, MX }, 'google._domainkey': { TXT: ['p=x'] } } });
  });

  it('the Zoho Mail DKIM selector "zoho" (zoho._domainkey, /guides/zoho-mail) is on the list', () => {
    expect(withMx([{ preset: 'dkim', selector: 'zoho' as never, value: 'v=DKIM1; k=rsa; p=MIGf' }])).toEqual({
      ok: true,
      records: { '@': { A, MX }, 'zoho._domainkey': { TXT: ['v=DKIM1; k=rsa; p=MIGf'] } },
    });
    expect(presetForRecord('zoho._domainkey', 'v=DKIM1; k=rsa; p=MIGf', 'alice')).toEqual({ preset: 'dkim', selector: 'zoho' });
  });

  it('a selector on a preset that is not DKIM is refused', () => expect(cname([{ preset: 'atproto', selector: 's1', value: GOOD.atproto }])).toEqual(fail(SELECTOR_ONLY_DKIM)));

  it('a selector used for a TXT key and a CNAME is refused', () =>
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'dkim', selector: 's1', value: 'p=x' }], dkimCname: [{ selector: 's1', target: 'a.example.com' }] }, MX, CTX))
      .toEqual(fail('A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.')));
});

describe('which pods can hold which presets', () => {
  it.each(['spf', 'dmarc', 'dkim'] as const)('email preset %s is refused without approved MX and accepted with it', (preset) => {
    const e: TxtEntry = preset === 'dkim' ? { preset, selector: 's1', value: GOOD.dkim } : { preset, value: GOOD[preset] };
    expect(server([e])).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(cname([e])).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(reserved([e])).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(withMx([e])).toMatchObject({ ok: true });
  });

  it.each(['search-console', 'replit', 'zoho', 'at-other'] as const)('pod-name preset %s: A pods only; refused on a CNAME and on a reserved pod', (preset) => {
    const e: TxtEntry = { preset, value: GOOD[preset] };
    expect(server([e])).toEqual({ ok: true, records: { '@': { A, TXT: [GOOD[preset]] } } });
    expect(cname([e])).toEqual(fail(TXT_AT_NEEDS_A));
    expect(reserved([e])).toEqual(fail(TXT_AT_NEEDS_POINT));
    // An owner's edit moving to a CNAME host is told to remove them first.
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt: [e] }, [], CTX)).toEqual(fail(TXT_SWITCH));
  });

  it('Fly.io needs A records: refused on a CNAME and a reserved pod', () => {
    const e: TxtEntry = { preset: 'fly', value: GOOD.fly };
    expect(server([e])).toMatchObject({ ok: true });
    expect(cname([e])).toEqual(fail(presetNeedsA('Fly.io')));
    expect(reserved([e])).toEqual(fail(presetNeedsA('Fly.io')));
    expect(presetNeedsA('Fly.io')).toBe("Fly.io verification needs A records. Point the pod at your server's IP address first.");
  });

  it('a reserved pod holds the verification presets under its name', () => {
    expect(reserved([{ preset: 'atproto', value: GOOD.atproto }, { preset: 'ghpages', value: GOOD.ghpages }])).toEqual({
      ok: true,
      records: { _atproto: { TXT: [GOOD.atproto] }, '_github-pages-challenge-alice-dev': { TXT: [GOOD.ghpages] } },
    });
  });

  it('GitHub Pages without a login is refused (never a name from elsewhere)', () =>
    expect(buildUnpointedRecords({ txt: [{ preset: 'ghpages', value: 'abc' }] })).toEqual(fail(GHPAGES_NEEDS_GITHUB)));

  it('presetsFor offers what the pod can hold', () => {
    const ids = (pod: Parameters<typeof presetsFor>[0], g?: 'verify' | 'email') => presetsFor(pod, g).map((p) => p.id);
    expect(ids({ a: false, mx: false, unpointed: true })).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'acme', 'custom']);
    expect(ids({ a: false, mx: false, unpointed: false })).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'acme', 'custom']);
    expect(ids({ a: true, mx: false, unpointed: false })).toEqual(['atproto', 'discord', 'ghpages', 'railway', 'codeberg', 'gitlab', 'fly', 'acme', 'search-console', 'replit', 'zoho', 'at-other', 'custom']);
    expect(ids({ a: true, mx: true, unpointed: false }, 'email')).toEqual(['spf', 'dmarc', 'dkim']);
  });
});

describe('reading stored records back as presets', () => {
  it('matches names (and on the pod name, the value prefix)', () => {
    expect(presetForRecord('_atproto', GOOD.atproto, 'alice')).toEqual({ preset: 'atproto' });
    expect(presetForRecord('_github-pages-challenge-alice', 'abc', 'Alice')).toEqual({ preset: 'ghpages' });
    expect(presetForRecord('_github-pages-challenge-bob', 'abc', 'alice')).toEqual({ preset: 'custom', name: '_github-pages-challenge-bob' });
    expect(presetForRecord('@', 'google-site-verification=x', 'alice')).toEqual({ preset: 'search-console' });
    expect(presetForRecord('@', 'replit-verify=x', 'alice')).toEqual({ preset: 'replit' });
    expect(presetForRecord('@', 'zoho-verification=x', 'alice')).toEqual({ preset: 'zoho' });
    expect(presetForRecord('@', 'V=SPF1 -all', 'alice')).toEqual({ preset: 'spf' });
    expect(presetForRecord('@', 'anything', 'alice')).toEqual({ preset: 'at-other' });
    expect(presetForRecord('_dmarc', 'v=DMARC1', 'alice')).toEqual({ preset: 'dmarc' });
    expect(presetForRecord('s1._domainkey', 'p=x', 'alice')).toEqual({ preset: 'dkim', selector: 's1' });
  });
  it('a name or value no preset makes reads as a custom record when the custom rules accept it, else null', () => {
    for (const [label, value] of [['_custom', 'x'], ['_github-challenge-org', 'x'], ['_discord', 'not-dh']])
      expect(presetForRecord(label, value, 'alice'), label).toEqual({ preset: 'custom', name: label });
    for (const [label, value] of [['zmail._domainkey', 'p=x'], ['_psl', 'x'], ['_x', 'v=spf1 -all']]) expect(presetForRecord(label, value, 'alice'), label).toBeNull();
  });
  it('atPresetFor maps a plain value on the pod name', () => {
    expect(atPresetFor(' google-site-verification=x ')).toBe('search-console');
    expect(atPresetFor('v=spf1 -all')).toBe('spf');
    expect(atPresetFor('hello')).toBe('at-other');
  });
});
