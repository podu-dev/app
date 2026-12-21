import { describe, expect, it } from 'vitest';

// The claim form asks for the name only since the reserved lifecycle: the host picker and TXT helper
// tests that rendered it are gone (pointing moved to the pod page). These check the host and verification data that
// the pointing UI and the guides still share.
import { CLAIM_HOSTS } from '@/app/(dash)/pods/[name]/_components/hosts';
import { guideBySlug } from '@/content/site/guides/hosts';
import { HOSTS } from '@/content/site/home/hosts';
import { buildRecords, TARGET_HOST_IDS } from '@/lib/pods/records';
import { txtPreset } from '@/lib/pods/txt-presets';
import { HOST_LABEL, TARGET_HOSTS } from '@/app/(dash)/pods/[name]/_components/pod-view';

const NEW_PRESETS = [
  { id: 'railway', label: 'Railway', guide: 'railway', target: 'g05ns7.up.railway.app' },
  { id: 'flyio', label: 'Fly.io', guide: 'fly-io', target: 'abc123.myapp.fly.dev' },
  { id: 'codeberg', label: 'Codeberg Pages', guide: 'codeberg-pages', target: 'codeberg.page' },
  { id: 'hashnode', label: 'Hashnode', guide: 'hashnode', target: 'hashnode.network' },
  { id: 'surge', label: 'Surge', guide: 'surge', target: 'geo.surge.world' },
  { id: 'azureswa', label: 'Azure Static Web Apps', guide: 'azure-static-web-apps', target: 'yourapp.azurestaticapps.net' },
  { id: 'heroku', label: 'Heroku', guide: 'heroku', target: 'target-heroku-shows.herokudns.com' },
  { id: 'digitalocean', label: 'DigitalOcean App Platform', guide: 'digitalocean', target: 'yourapp.ondigitalocean.app' },
  { id: 'gitlab', label: 'GitLab Pages', guide: 'gitlab-pages', target: 'namespace.gitlab.io' },
] as const;

describe('claim host presets', () => {
  it('lists the new hosting presets after the home page hosts, each with its guide', () => {
    expect(CLAIM_HOSTS.map((h) => h.id)).toEqual(['vercel', 'netlify', 'ghpages', 'render', 'cfpages', 'railway', 'flyio', 'codeberg', 'hashnode', 'surge', 'azureswa', 'heroku', 'digitalocean', 'gitlab', 'other', 'server']);
    for (const p of NEW_PRESETS) {
      const h = CLAIM_HOSTS.find((x) => x.id === p.id)!;
      expect(h).toMatchObject({ label: p.label, guide: p.guide, type: 'CNAME' });
      expect(guideBySlug(h.guide!)?.group).toBe('hosting');
      expect(h.placeholder && h.hint && h.next).toBeTruthy();
    }
    // Every home page host is on the claim page too, linking to the same guide.
    for (const home of HOSTS) expect(CLAIM_HOSTS.some((h) => h.guide === home.guide)).toBe(true);
  });

  it('other: any CNAME target, no guide of its own (the form links to the guides index), no verification preset', () => {
    const other = CLAIM_HOSTS.find((h) => h.id === 'other')!;
    expect(other).toMatchObject({ label: 'Other host', type: 'CNAME' });
    expect(other.guide).toBeUndefined();
    expect(other.verify).toBeUndefined();
    expect(other.hint).toBe('Add this pod as a custom domain at your host first, then paste the address it gives you for a CNAME.');
  });

  it('each CNAME preset placeholder is a target the preset accepts (own server shows a documentation-only address)', () => {
    for (const h of CLAIM_HOSTS.filter((x) => x.id !== 'server')) expect(buildRecords({ host: h.id, target: h.placeholder })).toMatchObject({ ok: true });
  });

  it('claim host ids and My Pods labels come from the one host list (the API enum: tests/api/pods.test.ts)', () => {
    expect(CLAIM_HOSTS.map((h) => h.id).sort()).toEqual([...TARGET_HOST_IDS].sort());
    expect(TARGET_HOSTS).toEqual([...TARGET_HOST_IDS]);
    for (const h of CLAIM_HOSTS) expect(HOST_LABEL[h.id]).toBeTruthy();
  });
});

describe('Vercel preset', () => {
  const vercel = () => CLAIM_HOSTS.find((h) => h.id === 'vercel')!;

  it('asks for the value Vercel shows, names no universal value and has no _vercel TXT', () => {
    const v = vercel();
    expect(v.placeholder).toBe('d1d4fc829fe7bc7c.vercel-dns-017.com');
    expect(v.hint).toMatch(/Copy the value Vercel shows/);
    expect(v.hint).toContain('cname.vercel-dns.com');
    expect(v.hint).toMatch(/older projects/i);
    expect(v.hint).toContain('_vercel.podu.dev');
    expect(v.hint).toContain('add the value it shows under Verification on this page');
    expect(v.hint).not.toContain('support@podu.dev');
    expect(v).not.toHaveProperty('verify');
    expect(JSON.stringify(CLAIM_HOSTS)).not.toContain('"_vercel"');
  });
});

describe('host verification TXT', () => {
  // The names, value shapes and guide matches of the presets are in tests/pods/txt-presets.test.ts.
  it('each host that asks for a TXT record names a TXT preset', () => {
    const asks = CLAIM_HOSTS.filter((h) => h.verify).map((h) => [h.id, h.verify]);
    expect(asks).toEqual([
      ['ghpages', 'ghpages'],
      ['railway', 'railway'],
      ['codeberg', 'codeberg'],
      ['gitlab', 'gitlab'],
    ]);
    for (const [, id] of asks) expect(txtPreset(id!)?.group).toBe('verify');
  });
});
