import { describe, it, expect } from 'vitest';
import { domainBelongsToPod, sharedPreset, SHARED_LABELS, SHARED_PRESETS } from '@/lib/pods/shared-presets';

const vercel = sharedPreset('vercel')!;
const TOKEN = '4548a860cfcb9bfe65da';

describe('parent verification presets', () => {
  it('ships Vercel only, at _vercel', () => {
    expect(SHARED_PRESETS.map((p) => [p.id, p.label])).toEqual([['vercel', '_vercel']]);
    expect([...SHARED_LABELS]).toEqual(['_vercel']);
    expect(sharedPreset('netlify')).toBeUndefined();
  });
});

describe('Vercel value', () => {
  it('accepts the pod itself and names under it, stored lower case', () => {
    expect(vercel.parse(`vc-domain-verify=alice.podu.dev,${TOKEN}`, 'alice')).toEqual({ ok: true, value: `vc-domain-verify=alice.podu.dev,${TOKEN}`, domain: 'alice.podu.dev' });
    expect(vercel.parse(`  vc-domain-verify=www.alice.podu.dev,${TOKEN}\t`, 'alice')).toMatchObject({ ok: true, domain: 'www.alice.podu.dev' });
    expect(vercel.parse(`VC-Domain-Verify=ALICE.PODU.DEV,${TOKEN.toUpperCase()}`, 'alice')).toEqual({ ok: true, value: `vc-domain-verify=alice.podu.dev,${TOKEN}`, domain: 'alice.podu.dev' });
    expect(vercel.parse(`vc-domain-verify=a.b.alice.podu.dev,${TOKEN}`, 'ALICE')).toMatchObject({ ok: true });
  });

  it('refuses a domain that is not the pod, compared label by label', () => {
    for (const domain of ['evilalice.podu.dev', 'alice.podu.dev.evil.com', 'alice-podu.dev', 'bob.podu.dev', 'podu.dev', 'alice.podu.de', 'xalice.podu.dev', 'alice.xpodu.dev', 'example.com', 'xn--alice-9ua.podu.dev']) {
      const r = vercel.parse(`vc-domain-verify=${domain},${TOKEN}`, 'alice');
      expect(r, domain).toMatchObject({ ok: false, error: expect.stringContaining('another domain') });
    }
  });

  it('refuses malformed values', () => {
    const bad = [
      `vc-domain-verify=alice.podu.dev.,${TOKEN}`, // trailing dot
      `vc-domain-verify=.alice.podu.dev,${TOKEN}`, // empty label
      `vc-domain-verify=a..alice.podu.dev,${TOKEN}`,
      `vc-domain-verify=-x.alice.podu.dev,${TOKEN}`,
      `vc-domain-verify=alice.podu.dev ,${TOKEN}`, // inner space
      `vc-domain-verify= alice.podu.dev,${TOKEN}`,
      `vc-domain-verify=alice.podu.dev, ${TOKEN}`,
      `"vc-domain-verify=alice.podu.dev,${TOKEN}"`, // quotes
      `vc-domain-verify="alice.podu.dev",${TOKEN}`,
      `vc-domain-verify=alice.podu.dev,bob.podu.dev,${TOKEN}`, // two domains
      `vc-domain-verify=alice.podu.dev,${TOKEN}\nvc-domain-verify=bob.podu.dev,${TOKEN}`, // newline
      `vc-domain-verify=alice.podu.dev,${TOKEN}\n`.repeat(2),
      `vc-domain-verify=alice.podu.dev,${TOKEN}-x`,
      `vc-domain-verify=alice.podu.dev,`,
      `vc-domain-verify=${TOKEN}`, // token only: can't be tied to a pod
      `vc-domain-verify=alice.podu.dev`,
      `google-site-verification=alice.podu.dev,${TOKEN}`,
      `vc-domain-verify:alice.podu.dev,${TOKEN}`,
      '',
      `vc-domain-verify=alice.podu.dev,${'a'.repeat(5000)}`,
      `vc-domain-verify=alice.podu.dev,${TOKEN}​`,
    ];
    for (const v of bad) expect(vercel.parse(v, 'alice'), JSON.stringify(v)).toMatchObject({ ok: false });
    // A value with no domain is a paste error, not a support case: the message shows the whole value to copy.
    const noDomain = vercel.parse(`vc-domain-verify=${TOKEN}`, 'alice');
    expect(noDomain).toMatchObject({ ok: false, error: expect.stringContaining('Copy the whole value Vercel shows; it names your pod, like vc-domain-verify=alice.podu.dev,') });
    expect(noDomain).not.toMatchObject({ error: expect.stringContaining('support@') });
  });
});

describe('domainBelongsToPod', () => {
  it('needs whole labels and valid label shapes', () => {
    expect(domainBelongsToPod('alice.podu.dev', 'alice')).toBe(true);
    expect(domainBelongsToPod('x.alice.podu.dev', 'alice')).toBe(true);
    expect(domainBelongsToPod('evilalice.podu.dev', 'alice')).toBe(false);
    expect(domainBelongsToPod('alice.podu.dev.', 'alice')).toBe(false);
    expect(domainBelongsToPod(`${'a'.repeat(64)}.alice.podu.dev`, 'alice')).toBe(false);
    expect(domainBelongsToPod(`${'a.'.repeat(130)}alice.podu.dev`, 'alice')).toBe(false);
  });
});
