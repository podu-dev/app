import { describe, expect, it } from 'vitest';
import { GUIDES } from '@/content/site/guides/hosts';
import { ACME_PRESET_TITLE, HTTPS_GUIDE, httpsGuideText } from '@/content/site/guides/https/content';
import { presetForRecord, txtPreset } from '@/lib/pods/txt-presets';
import { OWN_PROVIDERS } from '../helpers/own-providers';

const text = httpsGuideText();
const slugs = new Set(GUIDES.map((g) => g.slug));

describe('/guides/https content', () => {
  it('names the hosts that issue the certificate themselves, each linked to its own guide', () => {
    expect(HTTPS_GUIDE.hosts.map((h) => h.label)).toEqual(['Vercel', 'Netlify', 'GitHub Pages', 'Render', 'Cloudflare Pages', 'Railway', 'Fly.io']);
    for (const h of HTTPS_GUIDE.hosts) expect(slugs.has(h.guide), h.label).toBe(true);
  });

  it('GitHub Pages: Enforce HTTPS, up to 24 hours; Fly.io on A records: the _fly-ownership TXT record', () => {
    const host = (label: string) => HTTPS_GUIDE.hosts.find((h) => h.label === label)!.text;
    expect(host('GitHub Pages')).toContain('Enforce HTTPS');
    expect(host('GitHub Pages')).toContain('24 hours');
    expect(host('Fly.io')).toContain('`_fly-ownership`');
    expect(host('Fly.io')).toContain('A records');
  });

  it('own server: certbot with HTTP-01, DNS-01 through the acme preset, or TLS-ALPN-01', () => {
    const own = [HTTPS_GUIDE.ownServer.intro, ...HTTPS_GUIDE.ownServer.steps.flatMap((s) => [s.title, ...s.body])].join('\n');
    expect(own).toContain('certbot');
    expect(own).toContain('HTTP-01');
    expect(own).toContain('DNS-01');
    expect(own).toContain('`_acme-challenge`');
    expect(own).toContain('TLS-ALPN-01');
    expect(own).not.toMatch(/certbot doesn’t|doesn’t work on a pod/);
    const acme = txtPreset('acme')!;
    expect(ACME_PRESET_TITLE).toBe(acme.title);
    expect(own).toContain(`pick ${acme.title} and paste the value`);
    const rec = HTTPS_GUIDE.ownServer.steps.flatMap((s) => s.records ?? []);
    expect(rec).toHaveLength(1);
    expect(presetForRecord(rec[0].name, rec[0].value, 'alice')).toEqual({ preset: 'acme' });
  });

  it('says plainly that Podu never issues, stores or sees certificates or private keys', () => {
    expect(text).toContain('Podu never issues, stores or sees certificates or private keys.');
  });

  it('never mentions wildcard certificates or promises a Public Suffix List entry', () => {
    expect(text).not.toMatch(/wildcard/i);
    expect(text).not.toMatch(/public suffix/i);
  });

  it('explains the shared certificate limit neutrally, without blaming anyone', () => {
    expect(text).toMatch(/Let’s Encrypt limits how many new certificates/);
    expect(text).toMatch(/wait/i);
  });

  it('never names the providers Podu itself runs on, and only uses documentation IPs', () => {
    expect(JSON.stringify(HTTPS_GUIDE)).not.toMatch(OWN_PROVIDERS);
    for (const ip of text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []) expect(ip).toMatch(/^203\.0\.113\./);
  });
});
