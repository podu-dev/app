import { describe, expect, it } from 'vitest';
import { buildOverrides, classifyName } from '@/lib/pods/policy';
import { isProtectedName } from '@/lib/dns/protected';
import { OFFICIAL_NAMES, OFFICIAL_NAMES_TEXT } from '@/content/policies/official-names';

// Split hosting: dash.podu.dev is Podu's own app, where users sign in.
describe('dash.podu.dev is Podu’s own site', () => {
  it('no user can claim the dash name', () => {
    const verdict = classifyName('dash', buildOverrides([])).kind;
    expect(verdict !== 'ok' || isProtectedName('dash')).toBe(true);
  });

  it('the official-names text lists it, so users are not told the sign-in site is a user pod', () => {
    expect(OFFICIAL_NAMES).toContain('dash.podu.dev');
    expect(OFFICIAL_NAMES_TEXT).toContain('dash.podu.dev');
  });
});
