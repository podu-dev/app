import { describe, expect, it } from 'vitest';
import {
  buildEditRecords,
  buildRecords,
  buildUnpointedRecords,
  DUPLICATE_VALUE,
  EMAIL_AUTH_NEEDS_MX,
  isEmailTxtEntry,
  MAX_AT_TXT,
  MAX_TXT_NAMES,
  TXT_AT_NEEDS_A,
  TXT_AT_NEEDS_POINT,
  TXT_SWITCH,
  validateRecords,
  withoutEmailAuth,
  type PodRecords,
  type TxtEntry,
} from '@/lib/pods/records';
import {
  CUSTOM_NAME_HELP,
  NAME_ONLY_CUSTOM,
  parseCustomName,
  PICK_DKIM,
  PICK_DMARC,
  PODU_NAME,
  PODU_TXT_LABELS,
  presetForRecord,
  presetsFor,
  SPF_AT_ONLY,
  txtPreset,
  TXT_PRESETS,
  txtRows,
} from '@/lib/pods/txt-presets';
import { MAIL_POLICY_LABELS } from '@/lib/pods/txt-values';
import { PLATFORM_LABELS } from '@/lib/dns/protected';
import { SHARED_LABELS } from '@/lib/pods/shared-presets';
import { currentTxt } from '@/app/(dash)/pods/[name]/_components/pod-view';

const CTX = { login: 'alice', podName: 'alice' };
const A = ['8.8.8.8'];
const MX = [{ priority: 10, host: 'mx.example.com' }];
const fail = (error: string) => ({ ok: false, error });
const custom = (name: string, value: string): TxtEntry => ({ preset: 'custom', name, value });
const server = (txt: TxtEntry[]) => buildRecords({ host: 'server', target: '8.8.8.8', txt }, { ctx: CTX });
const cname = (txt: TxtEntry[]) => buildRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, { ctx: CTX });
const cnameEdit = (txt: TxtEntry[]) => buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, [], CTX);
const withMx = (txt: TxtEntry[]) => buildEditRecords({ host: 'server', target: '8.8.8.8', txt }, MX, CTX);
const reserved = (txt: TxtEntry[]) => buildUnpointedRecords({ txt }, CTX);
const DKIM_KEY = 'v=DKIM1; k=rsa; p=MIGf';
const ATPROTO = 'did=did:plc:abc123';

describe('the custom preset', () => {
  it('is "Custom TXT record" in the verify group, multi-value, with a typed name', () => {
    expect(txtPreset('custom')).toMatchObject({ id: 'custom', title: 'Custom TXT record', group: 'verify', where: 'custom', needs: 'any', multi: true });
    expect(TXT_PRESETS.filter((p) => p.where === 'custom').map((p) => p.id)).toEqual(['custom']);
  });

  it('is offered on every pod that can hold TXT: CNAME, A, reserved', () => {
    for (const pod of [
      { a: false, mx: false, unpointed: true },
      { a: false, mx: false, unpointed: false },
      { a: true, mx: false, unpointed: false },
      { a: true, mx: true, unpointed: false },
    ])
      expect(presetsFor(pod, 'verify').map((p) => p.id), JSON.stringify(pod)).toContain('custom');
    expect(presetsFor({ a: true, mx: true, unpointed: false }, 'email').map((p) => p.id)).toEqual(['spf', 'dmarc', 'dkim']);
  });

  it('the plain messages', () => {
    expect(CUSTOM_NAME_HELP).toBe('Use @ for the pod name, or a name that starts with an underscore, like _myservice.');
    expect(PODU_NAME).toBe('That name is used by Podu. Pick another one.');
    expect(PICK_DMARC).toBe(`For a DMARC record, pick ${txtPreset('dmarc')!.title}.`);
    expect(PICK_DKIM).toBe(`For a DKIM key, pick ${txtPreset('dkim')!.title}.`);
    expect(SPF_AT_ONLY).toBe('SPF goes on the pod name (@).');
    expect(NAME_ONLY_CUSTOM).toBe('Only a custom TXT record takes a name.');
  });
});

describe('parseCustomName', () => {
  it('accepts @ and one _x label, trimmed and lower-cased', () => {
    expect(parseCustomName(' @ ')).toEqual({ ok: true, name: '@' });
    expect(parseCustomName('_myservice')).toEqual({ ok: true, name: '_myservice' });
    expect(parseCustomName(' _MyService ')).toEqual({ ok: true, name: '_myservice' });
    expect(parseCustomName(`_${'a'.repeat(62)}`)).toEqual({ ok: true, name: `_${'a'.repeat(62)}` });
  });

  it.each(['myservice', '_a.b', 'a._b', '*', '_*', '*._x', '', '  ', '_', '_-x', '_x-', `_${'a'.repeat(63)}`, '_x y', '@@', '_é'])('refuses %j with the help text', (n) =>
    expect(parseCustomName(n)).toEqual(fail(CUSTOM_NAME_HELP)));

  it('refuses a name that is not a string', () => {
    for (const n of [undefined, null, 5, {}]) expect(parseCustomName(n)).toEqual(fail(CUSTOM_NAME_HELP));
  });

  it.each(['_psl', '_vercel', '_dnsauth', '_github-challenge-podu-dev', '_gh-podu-dev-o', '_PSL', ' _Vercel '])('refuses the Podu name %j', (n) =>
    expect(parseCustomName(n)).toEqual(fail(PODU_NAME)));

  it('the Podu names come from the protected labels and the shared sets, never a preset name or a mail-policy name', () => {
    const fromLists = [...PLATFORM_LABELS, ...SHARED_LABELS].filter((l) => l.startsWith('_'));
    for (const l of fromLists) {
      const r = parseCustomName(l, { mx: true });
      if (r.ok) expect(['_acme-challenge', ...MAIL_POLICY_LABELS], l).toContain(l);
      else expect(r.error.length, l).toBeGreaterThan(0);
    }
    expect([...PODU_TXT_LABELS].sort()).toEqual(['_dnsauth', '_gh-podu-dev-o', '_github-challenge-podu-dev', '_psl', '_vercel']);
  });

  it('_dmarc and DKIM names point to their presets', () => {
    expect(parseCustomName('_dmarc')).toEqual(fail(PICK_DMARC));
    expect(parseCustomName('_DMARC', { mx: true })).toEqual(fail(PICK_DMARC));
    for (const n of ['_domainkey', 's1._domainkey', 'x.y._domainkey', '_x._domainkey']) expect(parseCustomName(n, { mx: true }), n).toEqual(fail(PICK_DKIM));
  });

  it('mail-policy names need approved MX', () => {
    expect([...MAIL_POLICY_LABELS]).toEqual(['_mta-sts', '_smtp', '_tls', '_bimi']);
    for (const n of MAIL_POLICY_LABELS) {
      expect(parseCustomName(n), n).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
      expect(parseCustomName(n, { mx: true }), n).toEqual({ ok: true, name: n });
    }
  });

  it('preset names are allowed as custom names', () => {
    for (const n of ['_acme-challenge', '_atproto', '_discord', '_railway-verify', '_fly-ownership', '_github-pages-challenge-alice']) expect(parseCustomName(n), n).toEqual({ ok: true, name: n });
  });
});

describe('custom records on the pod name (@)', () => {
  it('pass on an A pod, as one more value on the name', () =>
    expect(server([custom('@', ' my-service=abc '), { preset: 'search-console', value: 'google-site-verification=x' }])).toEqual({
      ok: true,
      records: { '@': { A, TXT: ['my-service=abc', 'google-site-verification=x'] } },
    }));
  it('are refused on a CNAME pod, on an edit moving to one, and on a reserved pod', () => {
    expect(cname([custom('@', 'x')])).toEqual(fail(TXT_AT_NEEDS_A));
    expect(cnameEdit([custom('@', 'x')])).toEqual(fail(TXT_SWITCH));
    expect(reserved([custom('@', 'x')])).toEqual(fail(TXT_AT_NEEDS_POINT));
  });
  it('an edit of a pod already on a CNAME host says A records are needed; moving a pod with TXT on its name says to remove it first', () => {
    const onCname: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' } };
    const onAWithTxt: PodRecords = { '@': { A, TXT: ['my-service=1'] } };
    const onAWithoutTxt: PodRecords = { '@': { A } };
    const edit = (now: PodRecords, txt: TxtEntry[]) => buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, [], CTX, now);
    for (const e of [custom('@', 'x'), { preset: 'at-other' as const, value: 'x' }]) {
      expect(edit(onCname, [e])).toEqual(fail(TXT_AT_NEEDS_A));
      expect(edit(onAWithoutTxt, [e])).toEqual(fail(TXT_AT_NEEDS_A));
      expect(edit(onAWithTxt, [e])).toEqual(fail(TXT_SWITCH));
    }
    // Without the current records the edit reads as a move (the older callers).
    expect(cnameEdit([custom('@', 'x')])).toEqual(fail(TXT_SWITCH));
  });
  it(`at most ${MAX_AT_TXT} values on the name, custom and presets together`, () => {
    const values = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? custom('@', `v${i}`) : { preset: 'at-other' as const, value: `v${i}` }));
    expect(MAX_AT_TXT).toBe(5);
    expect(server(values(5)).ok).toBe(true);
    expect(server(values(6))).toEqual(fail('Use 1 to 5 TXT values on the pod name.'));
  });
});

describe('custom records on _x names', () => {
  it('pass on CNAME, A and reserved pods; the name is lower-cased', () => {
    expect(cname([custom('_MyService', 'token=1')])).toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' }, _myservice: { TXT: ['token=1'] } } });
    expect(server([custom('_myservice', 'token=1')])).toEqual({ ok: true, records: { '@': { A }, _myservice: { TXT: ['token=1'] } } });
    expect(reserved([custom('_myservice', 'token=1')])).toEqual({ ok: true, records: { _myservice: { TXT: ['token=1'] } } });
  });

  it.each([
    ['myservice', CUSTOM_NAME_HELP],
    ['_a.b', CUSTOM_NAME_HELP],
    ['*', CUSTOM_NAME_HELP],
    ['_*', CUSTOM_NAME_HELP],
    ['_psl', PODU_NAME],
    ['_vercel', PODU_NAME],
    ['_dnsauth', PODU_NAME],
    ['_dmarc', PICK_DMARC],
    ['_domainkey', PICK_DKIM],
    ['s1._domainkey', PICK_DKIM],
    ['_mta-sts', EMAIL_AUTH_NEEDS_MX],
    ['_smtp', EMAIL_AUTH_NEEDS_MX],
    ['_tls', EMAIL_AUTH_NEEDS_MX],
    ['_bimi', EMAIL_AUTH_NEEDS_MX],
  ])('%j is refused (no MX)', (name, msg) => {
    expect(server([custom(name, 'x')])).toEqual(fail(msg));
    expect(reserved([custom(name, 'x')])).toEqual(fail(msg));
  });

  it('a mail-policy name passes with approved MX', () => {
    expect(withMx([custom('_mta-sts', 'v=STSv1; id=20261125')])).toEqual({ ok: true, records: { '@': { A, MX }, '_mta-sts': { TXT: ['v=STSv1; id=20261125'] } } });
    expect(withMx([custom('_bimi', 'v=BIMI1; l=https://example.com/logo.svg')]).ok).toBe(true);
  });

  it('preset names pass as custom names: _acme-challenge and _atproto', () => {
    const acme = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234';
    expect(cname([custom('_acme-challenge', acme)])).toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' }, '_acme-challenge': { TXT: [acme] } } });
    expect(cname([custom('_atproto', 'anything=1')])).toEqual({ ok: true, records: { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: ['anything=1'] } } });
  });

  it('a missing name is refused with the help text', () => expect(server([{ preset: 'custom', value: 'x' }])).toEqual(fail(CUSTOM_NAME_HELP)));

  it('a name with any other preset is refused', () => {
    expect(server([{ preset: 'atproto', name: '_atproto', value: ATPROTO }])).toEqual(fail(NAME_ONLY_CUSTOM));
    expect(server([{ preset: 'at-other', name: '@', value: 'x' }])).toEqual(fail(NAME_ONLY_CUSTOM));
    expect(withMx([{ preset: 'dkim', selector: 's1', name: 's1._domainkey', value: DKIM_KEY }])).toEqual(fail(NAME_ONLY_CUSTOM));
  });

  it('a selector with a custom record is refused', () => expect(server([{ ...custom('_x', 'y'), selector: 's1' }])).toEqual(fail('Only a DKIM key takes a selector.')));

  it('the value follows the common TXT value rules, trimmed', () => {
    expect(server([custom('_x', '')])).toEqual(fail('A TXT value must be 1–2048 characters.'));
    expect(server([custom('_x', 'café')]).ok).toBe(false);
    expect(server([custom('_x', '  a  ')])).toEqual({ ok: true, records: { '@': { A }, _x: { TXT: ['a'] } } });
  });

  it('the same value twice at one name is refused, custom or preset', () => {
    expect(server([custom('_x', 'a'), custom('_X', 'a')])).toEqual(fail(DUPLICATE_VALUE));
    expect(server([{ preset: 'atproto', value: ATPROTO }, custom('_atproto', ATPROTO)])).toEqual(fail(DUPLICATE_VALUE));
    expect(server([custom('@', 'replit-verify=x'), { preset: 'replit', value: 'replit-verify=x' }])).toEqual(fail(DUPLICATE_VALUE));
  });
});

describe('email values in a custom record', () => {
  const SPF = 'v=spf1 include:example.com ~all';
  const DMARC = 'v=DMARC1; p=none';
  it.each([SPF, DMARC, DKIM_KEY, 'p=abc'])('%j is refused on any name without MX', (v) => {
    for (const name of ['@', '_x', '_atproto']) expect(server([custom(name, v)]), name).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(reserved([custom('_x', v)])).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
  });
  it('with MX: SPF on @ passes, a second SPF on @ is refused, SPF on an _x name is refused', () => {
    expect(withMx([custom('@', SPF)])).toEqual({ ok: true, records: { '@': { A, MX, TXT: [SPF] } } });
    expect(withMx([custom('@', SPF), custom('@', 'v=spf1 -all')])).toEqual(fail('Only one SPF record (v=spf1) is allowed on the pod name.'));
    expect(withMx([{ preset: 'spf', value: SPF }, custom('@', 'v=spf1 -all')])).toEqual(fail('Only one SPF record (v=spf1) is allowed on the pod name.'));
    expect(withMx([custom('_x', SPF)])).toEqual(fail(SPF_AT_ONLY));
  });
  it('with MX: DMARC and DKIM values under a custom name point to their presets', () => {
    for (const name of ['@', '_x', '_mta-sts']) {
      expect(withMx([custom(name, DMARC)]), name).toEqual(fail(PICK_DMARC));
      expect(withMx([custom(name, DKIM_KEY)]), name).toEqual(fail(PICK_DKIM));
    }
  });
});

describe('the record gate (every write path)', () => {
  const at = (extra: PodRecords, mx: boolean, txt?: string[]): PodRecords => ({ '@': { A, ...(mx ? { MX } : {}), ...(txt ? { TXT: txt } : {}) }, ...extra });
  it('SPF on an _x name: needs MX, and with MX belongs on the pod name', () => {
    expect(validateRecords(at({ _x: { TXT: ['v=spf1 -all'] } }, false))).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords(at({ _x: { TXT: ['v=spf1 -all'] } }, true))).toEqual(fail(SPF_AT_ONLY));
  });
  it('DMARC- and DKIM-shaped values only at their own names', () => {
    expect(validateRecords(at({ _x: { TXT: ['v=DMARC1; p=none'] } }, false))).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords(at({ _x: { TXT: ['v=DMARC1; p=none'] } }, true))).toEqual(fail(PICK_DMARC));
    expect(validateRecords(at({}, true, ['v=DMARC1; p=none']))).toEqual(fail(PICK_DMARC));
    expect(validateRecords(at({ _x: { TXT: [DKIM_KEY] } }, true))).toEqual(fail(PICK_DKIM));
    expect(validateRecords(at({}, false, ['p=abc']))).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords({ _x: { TXT: ['p=abc'] } }, { unpointed: true })).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords(at({ _dmarc: { TXT: ['v=DMARC1; p=none'] }, 's1._domainkey': { TXT: [DKIM_KEY] } }, true, ['v=spf1 -all']))).toEqual({ ok: true });
  });
  it('mail-policy names need MX', () => {
    expect(validateRecords(at({ '_mta-sts': { TXT: ['v=STSv1; id=1'] } }, false))).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords({ _bimi: { TXT: ['v=BIMI1;'] } }, { unpointed: true })).toEqual(fail(EMAIL_AUTH_NEEDS_MX));
    expect(validateRecords(at({ '_mta-sts': { TXT: ['v=STSv1; id=1'] } }, true))).toEqual({ ok: true });
  });
  it('Podu names are refused as sub-names; preset names are not', () => {
    for (const k of PODU_TXT_LABELS) expect(validateRecords(at({ [k]: { TXT: ['x'] } }, true)), k).toEqual(fail(PODU_NAME));
    expect(validateRecords(at({ '_acme-challenge': { TXT: ['x'] }, _atproto: { TXT: ['y'] } }, false))).toEqual({ ok: true });
  });
});

describe(`at most ${MAX_TXT_NAMES} _x names`, () => {
  it('is 5', () => expect(MAX_TXT_NAMES).toBe(5));
  it('5 names pass, the 6th is refused (presets and custom mixed); email names are counted apart', () => {
    const five: TxtEntry[] = [{ preset: 'atproto', value: ATPROTO }, { preset: 'discord', value: 'dh=0abc' }, custom('_a', 'x'), custom('_b', 'x'), custom('_mta-sts', 'v=STSv1; id=1')];
    const email: TxtEntry[] = [{ preset: 'dmarc', value: 'v=DMARC1; p=none' }, { preset: 'dkim', selector: 's1', value: DKIM_KEY }, { preset: 'spf', value: 'v=spf1 -all' }];
    expect(withMx([...five, ...email]).ok).toBe(true);
    expect(withMx([...five, ...email, custom('_c', 'x')])).toEqual(fail('A pod can have at most 5 TXT names.'));
    expect(cname([...five.slice(0, 4), custom('_c', 'x'), custom('_d', 'x')])).toEqual(fail('A pod can have at most 5 TXT names.'));
    // Two values at one name are one name.
    expect(cname([...five.slice(0, 4), custom('_c', 'x'), custom('_c', 'y')]).ok).toBe(true);
  });
});

describe('a custom record at a preset name merges with the preset into one set', () => {
  it('custom + Bluesky at _atproto within the character cap passes; over the cap is refused', () => {
    expect(cname([{ preset: 'atproto', value: ATPROTO }, custom('_atproto', 'b'.repeat(2000))])).toEqual({
      ok: true,
      records: { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: [ATPROTO, 'b'.repeat(2000)] } },
    });
    expect(cname([{ preset: 'atproto', value: ATPROTO }, custom('_atproto', 'b'.repeat(2000)), custom('_atproto', 'c'.repeat(2000))])).toEqual(
      fail('The TXT values on one name can total at most 4000 characters.'),
    );
  });

  it('round-trips: a second Bluesky-shaped value reads back as custom, so the next edit keeps both', () => {
    const records: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: [ATPROTO, 'did=did:plc:second'] } };
    const rows = txtRows(records, 'alice');
    expect(rows).toEqual([
      { preset: 'atproto', name: '_atproto', value: ATPROTO },
      { preset: 'custom', name: '_atproto', value: 'did=did:plc:second' },
    ]);
    const txt = currentTxt(rows);
    expect(txt).toEqual([{ preset: 'atproto', value: ATPROTO }, custom('_atproto', 'did=did:plc:second')]);
    expect(buildEditRecords({ host: 'vercel', target: 'cname.vercel-dns.com', txt }, [], CTX)).toEqual({ ok: true, records });
  });

  it('a custom record at the Fly.io name on a pod without A records reads back as custom, so edits keep working', () => {
    const onCname: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' }, '_fly-ownership': { TXT: ['abc'] } };
    expect(cname([custom('_fly-ownership', 'abc')])).toEqual({ ok: true, records: onCname });
    expect(txtRows(onCname, 'alice')).toEqual([{ preset: 'custom', name: '_fly-ownership', value: 'abc' }]);
    expect(cnameEdit(currentTxt(txtRows(onCname, 'alice')))).toEqual({ ok: true, records: onCname });
    const onReserved: PodRecords = { '_fly-ownership': { TXT: ['abc'] } };
    expect(txtRows(onReserved, 'alice')).toEqual([{ preset: 'custom', name: '_fly-ownership', value: 'abc' }]);
    expect(reserved(currentTxt(txtRows(onReserved, 'alice')))).toEqual({ ok: true, records: onReserved });
    expect(txtRows({ '@': { A }, '_fly-ownership': { TXT: ['abc'] } }, 'alice')).toEqual([{ preset: 'fly', name: '_fly-ownership', value: 'abc' }]);
  });

  it('a pod with presets, custom names and custom @ values reads back and rebuilds the same records', () => {
    const records: PodRecords = {
      '@': { A, MX, TXT: ['google-site-verification=x', 'my-service=1', 'v=spf1 mx -all'] },
      _atproto: { TXT: [ATPROTO] },
      _myservice: { TXT: ['token=1', 'token=2'] },
      '_mta-sts': { TXT: ['v=STSv1; id=1'] },
      _discord: { TXT: ['not-a-discord-value'] },
      _dmarc: { TXT: ['v=DMARC1; p=none'] },
      's1._domainkey': { TXT: [DKIM_KEY] },
    };
    expect(validateRecords(records)).toEqual({ ok: true });
    const rows = txtRows(records, 'alice');
    expect(rows.map((r) => `${r.name} ${r.preset}`)).toEqual([
      '@ search-console',
      '@ at-other',
      '@ spf',
      '_atproto atproto',
      '_myservice custom',
      '_myservice custom',
      '_mta-sts custom',
      '_discord custom',
      '_dmarc dmarc',
      's1._domainkey dkim',
    ]);
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: currentTxt(rows) }, MX, CTX)).toEqual({ ok: true, records });
  });
});

describe('reading stored records back', () => {
  it('a name and value no preset makes but the custom rules accept reads as custom, with its name', () => {
    expect(presetForRecord('_custom', 'x', 'alice')).toEqual({ preset: 'custom', name: '_custom' });
    expect(presetForRecord('_discord', 'not-dh', 'alice')).toEqual({ preset: 'custom', name: '_discord' });
    expect(presetForRecord('_github-pages-challenge-bob', 'abc', 'alice')).toEqual({ preset: 'custom', name: '_github-pages-challenge-bob' });
    expect(presetForRecord('_mta-sts', 'v=STSv1; id=1', 'alice')).toEqual({ preset: 'custom', name: '_mta-sts' });
  });
  it('what the custom rules refuse still reads as null', () => {
    for (const [label, value] of [['zmail._domainkey', 'p=x'], ['_psl', 'x'], ['_x', 'v=spf1 -all'], ['_x', 'v=DMARC1'], ['_x', 'p=abc'], ['mail', 'x']])
      expect(presetForRecord(label, value, 'alice'), `${label} ${value}`).toBeNull();
  });
  it('email records keep their presets', () => {
    expect(presetForRecord('@', 'v=spf1 -all', 'alice')).toEqual({ preset: 'spf' });
    expect(presetForRecord('_dmarc', 'v=DMARC1', 'alice')).toEqual({ preset: 'dmarc' });
    expect(presetForRecord('s1._domainkey', 'p=x', 'alice')).toEqual({ preset: 'dkim', selector: 's1' });
  });
  it('a pod with every preset kind reads back with the same presets as before', () => {
    const records: PodRecords = {
      '@': { A, MX, TXT: ['google-site-verification=a', 'replit-verify=b', 'zoho-verification=c', 'other=d', 'v=spf1 -all'] },
      _atproto: { TXT: [ATPROTO] },
      _discord: { TXT: ['dh=0abc'] },
      '_github-pages-challenge-alice': { TXT: ['gh1'] },
      '_railway-verify': { TXT: ['railway-verify=r'] },
      '_git-pages-repository': { TXT: ['https://codeberg.org/a/b.git'] },
      _dmarc: { TXT: ['v=DMARC1; p=none'] },
      's1._domainkey': { TXT: [DKIM_KEY] },
    };
    expect(txtRows(records, 'alice').map((r) => [r.name, r.preset, r.selector])).toEqual([
      ['@', 'search-console', undefined],
      ['@', 'replit', undefined],
      ['@', 'zoho', undefined],
      ['@', 'at-other', undefined],
      ['@', 'spf', undefined],
      ['_atproto', 'atproto', undefined],
      ['_discord', 'discord', undefined],
      ['_github-pages-challenge-alice', 'ghpages', undefined],
      ['_railway-verify', 'railway', undefined],
      ['_git-pages-repository', 'codeberg', undefined],
      ['_dmarc', 'dmarc', undefined],
      ['s1._domainkey', 'dkim', 's1'],
    ]);
    const fly: PodRecords = { '@': { A }, '_fly-ownership': { TXT: ['f1'] }, '_acme-challenge': { TXT: ['A'.repeat(43), 'B'.repeat(43)] } };
    expect(txtRows(fly, 'alice').map((r) => r.preset)).toEqual(['fly', 'acme', 'acme']);
  });
});

describe('removing MX removes the email records, custom ones included', () => {
  const kept: TxtEntry[] = [custom('_myservice', 'token=1'), { preset: 'at-other', value: 'keep' }, { preset: 'atproto', value: ATPROTO }];
  const email: TxtEntry[] = [
    { preset: 'spf', value: 'v=spf1 mx -all' },
    { preset: 'dmarc', value: 'v=DMARC1; p=none' },
    { preset: 'dkim', selector: 's1', value: DKIM_KEY },
    custom('_mta-sts', 'v=STSv1; id=1'),
    custom('_smtp', 'x'),
    custom('@', 'v=spf1 -all'),
    custom('_x', 'p=abc'),
    custom('_dmarc', 'v=DMARC1'),
    { preset: 'fly', value: 'v=spf1 -all' },
  ];
  it('isEmailTxtEntry: email presets, mail-policy names, email-shaped values', () => {
    for (const e of email) expect(isEmailTxtEntry(e), JSON.stringify(e)).toBe(true);
    for (const e of kept) expect(isEmailTxtEntry(e), JSON.stringify(e)).toBe(false);
    expect(isEmailTxtEntry(custom(' _MTA-STS ', 'x'))).toBe(true);
  });
  it('an edit with mx: [] drops them and keeps the other custom records', () =>
    expect(buildEditRecords({ host: 'server', target: '8.8.8.8', txt: [...kept, ...email.slice(0, 5)], mx: [] }, MX, CTX)).toEqual({
      ok: true,
      records: { '@': { A, TXT: ['keep'] }, _myservice: { TXT: ['token=1'] }, _atproto: { TXT: [ATPROTO] } },
    }));
  it('withoutEmailAuth drops mail-policy names and email-shaped values on any name, keeping the rest', () => {
    const records: PodRecords = {
      '@': { A, MX, TXT: ['v=spf1 -all', 'keep', 'p=abc'] },
      '_mta-sts': { TXT: ['v=STSv1; id=1'] },
      _tls: { TXT: ['x'] },
      _bimi: { TXT: ['v=BIMI1;'] },
      _smtp: { TXT: ['x'] },
      _myservice: { TXT: ['token=1', 'v=DMARC1; p=none'] },
      _only: { TXT: ['v=spf1 -all'] },
      _dmarc: { TXT: ['v=DMARC1; p=none'] },
    };
    expect(withoutEmailAuth(records)).toEqual({ '@': { A, MX, TXT: ['keep'] }, _myservice: { TXT: ['token=1'] } });
    expect(records['@'].TXT).toHaveLength(3);
  });
});
