import { describe, expect, it, vi } from 'vitest';
import { GUIDE_GROUPS, GUIDES, recordBlock, type Guide } from '@/content/site/guides/hosts';
import { OLD_GUIDE_HASHES, oldHashTarget } from '@/content/site/guides/old-hashes';
import {
  buildRecords,
  DKIM_LABEL_RE,
  EMAIL_AUTH_NEEDS_MX,
  isSpf,
  TXT_LABEL_RE,
  validateRecords,
  type ClaimTarget,
  type PodRecords,
} from '@/lib/pods/records';
import { SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { isDkimSelector, presetForRecord } from '@/lib/pods/txt-presets';
import { validateHostname, validateTxtValue } from '@/lib/pods/validate';
import { OWN_PROVIDERS, withoutPickedHosts } from '../helpers/own-providers';

// Guide examples use the documentation range 203.0.113.0/24, which the real IP check (rightly) refuses as not
// public. Let only that range through here, so the rest of validateRecords still runs on every guide's records.
vi.mock('@/lib/pods/validate', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/pods/validate')>();
  return {
    ...real,
    validatePublicIp: (ip: string) => (/^203\.0\.113\.\d{1,3}$/.test(ip) ? { ok: true as const } : real.validatePublicIp(ip)),
  };
});

const SLUGS = [
  'vercel',
  'netlify',
  'github-pages',
  'render',
  'cloudflare-pages',
  'railway',
  'fly-io',
  'codeberg-pages',
  'hashnode',
  'surge',
  'azure-static-web-apps',
  'heroku',
  'digitalocean',
  'gitlab-pages',
  'replit',
  'own-server',
  'homelab',
  'google-search-console',
  'search-console-domain',
  'bluesky',
  'discord',
  'github-org-domain',
  'improvmx',
  'zoho-mail',
  'nameservers',
];

/** Any CNAME host on the claim form: buildRecords only cares that it isn't `server`. */
const SOME_CNAME_HOST = 'netlify';

/** The guides' example login and pod. */
const CTX = { login: 'alice', podName: 'alice' };
/**
 * Guide TXT records that no preset makes (a TXT record is added only by picking what it is for, and
 * `custom`/`github-org` went). The GitHub organisation guide no longer needs one, so none is left.
 */
const NO_PRESET_YET: string[] = [];
const noPreset = (g: Guide) =>
  g.records.filter((r) => r.type === 'TXT' && !presetForRecord(r.name, r.value, CTX.login)).map((r) => `${g.slug} ${r.name}`);

/**
 * A guide's records as the edit input buildRecords takes: A records make it an own-server pod, a CNAME a host pod, each
 * TXT record goes to `txt` as the preset that makes it, a DKIM CNAME to `dkimCname`, MX (only reached through an
 * approved request) to `mx`. Guides that show only `_x` TXT records get a plain CNAME, as any pod has.
 */
function asClaim(g: Guide): ClaimTarget {
  const a = g.records.filter((r) => r.type === 'A').map((r) => r.value);
  const cname = g.records.find((r) => r.type === 'CNAME' && r.name === '@')?.value;
  const mx = g.records.filter((r) => r.type === 'MX').map((r) => {
    const [priority, host] = r.value.split(' ');
    return { priority: Number(priority), host };
  });
  const dkimCname = g.records
    .filter((r) => r.type === 'CNAME' && r.name !== '@')
    .flatMap((r) => {
      const selector = r.name.replace(/\._domainkey$/, '');
      return isDkimSelector(selector) ? [{ selector, target: r.value }] : [];
    });
  return {
    host: a.length ? 'server' : SOME_CNAME_HOST,
    target: a.length ? a.join(',') : (cname ?? 'alice.github.io'),
    txt: g.records.filter((r) => r.type === 'TXT').flatMap((r) => {
      const p = presetForRecord(r.name, r.value, CTX.login);
      return p ? [{ ...p, value: r.value }] : [];
    }),
    ...(dkimCname.length ? { dkimCname } : {}),
    ...(mx.length ? { mx } : {}),
  };
}

/** The NS guide's records as stored: NS never goes through buildRecords (only an approved request sets it). */
const nsRecords = (g: Guide): PodRecords => ({ '@': { NS: g.records.filter((r) => r.type === 'NS').map((r) => r.value) } });

const allText = (g: Guide) => [g.label, g.title, g.summary, g.intro, ...g.setup, ...g.podu, g.https, ...g.troubleshooting].join('\n');
const guide = (slug: string) => GUIDES.find((g) => g.slug === slug)!;
const needsMx = (g: Guide) => g.records.some((r) => r.type === 'MX');

describe('guide list', () => {
  it('has the 25 guides with unique, URL-safe slugs', () => {
    expect(GUIDES.map((g) => g.slug)).toEqual(SLUGS);
    for (const s of SLUGS) expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('groups them as 17 hosting, 5 verification, 2 email, 1 advanced', () => {
    const count = (id: string) => GUIDES.filter((g) => g.group === id).length;
    expect(GUIDE_GROUPS.map((g) => g.id)).toEqual(['hosting', 'verification', 'email', 'advanced']);
    expect([count('hosting'), count('verification'), count('email'), count('advanced')]).toEqual([17, 5, 2, 1]);
  });

  it('every guide has setup steps, Podu steps, records, an HTTPS note and a 2 to 4 item checklist', () => {
    for (const g of GUIDES) {
      expect(g.setup.length, g.slug).toBeGreaterThan(0);
      expect(g.podu.length, g.slug).toBeGreaterThan(0);
      expect(g.records.length, g.slug).toBeGreaterThan(0);
      expect(g.https, g.slug).not.toBe('');
      expect(g.troubleshooting.length, g.slug).toBeGreaterThanOrEqual(2);
      expect(g.troubleshooting.length, g.slug).toBeLessThanOrEqual(4);
    }
  });

  it('leaves out the hosts that still need records Podu cannot create (Firebase, Koyeb)', () => {
    const text = JSON.stringify(GUIDES).toLowerCase();
    for (const dropped of ['firebase', 'koyeb']) expect(text).not.toContain(dropped);
  });

  it('no guide uses the slug of the HTTPS page', () => {
    expect(SLUGS).not.toContain('https');
  });
});

describe('every record is one Podu can create', () => {
  it('every TXT record in a guide is one a preset makes', () => {
    expect(NO_PRESET_YET).toEqual([]);
    expect(GUIDES.flatMap(noPreset)).toEqual(NO_PRESET_YET);
    for (const g of GUIDES) for (const r of g.records.filter((x) => x.type === 'CNAME' && x.name !== '@')) expect(isDkimSelector(r.name.replace(/\._domainkey$/, '')), g.slug).toBe(true);
  });

  it('the records build through buildRecords, the same path claims and edits use (MX where the guide needs approved email)', () => {
    for (const g of GUIDES.filter((x) => x.group !== 'advanced')) {
      const built = buildRecords(asClaim(g), { ctx: CTX });
      expect(built, g.slug).toMatchObject({ ok: true });
      if (built.ok) expect(validateRecords(built.records), g.slug).toEqual({ ok: true });
    }
  });

  it('own nameservers pass the validator with NS allowed, and only there', () => {
    const ns = guide('nameservers');
    expect(validateRecords(nsRecords(ns), { allowNs: true })).toEqual({ ok: true });
    expect(validateRecords(nsRecords(ns))).toMatchObject({ ok: false });
    for (const g of GUIDES) if (g.records.some((r) => r.type === 'NS')) expect(g.group, g.slug).toBe('advanced');
  });

  it('a guide that needs approved email fails without its MX records, so it really depends on the request', () => {
    for (const g of GUIDES.filter(needsMx)) {
      expect(g.group, g.slug).toBe('email');
      const emailAuth = g.records.some((r) => (r.type === 'TXT' && r.name === '@' && isSpf(r.value)) || r.name === '_dmarc' || DKIM_LABEL_RE.test(r.name));
      if (emailAuth) expect(buildRecords({ ...asClaim(g), mx: [] }, { ctx: CTX }), g.slug).toEqual({ ok: false, error: EMAIL_AUTH_NEEDS_MX });
    }
  });

  it('TXT on the pod name only in guides for pods on A records; on a CNAME it is refused', () => {
    const withAtTxt = GUIDES.filter((g) => g.records.some((r) => r.type === 'TXT' && r.name === '@'));
    expect(withAtTxt.map((g) => g.slug)).toEqual(['replit', 'search-console-domain', 'improvmx', 'zoho-mail']);
    for (const g of withAtTxt) {
      expect(g.records.some((r) => r.type === 'A'), g.slug).toBe(true);
      expect(buildRecords({ ...asClaim(g), host: SOME_CNAME_HOST, target: 'alice.github.io', mx: [] }, { ctx: CTX }), g.slug).toMatchObject({ ok: false });
    }
  });

  it('record names are the pod name, one underscore label, _dmarc or <selector>._domainkey', () => {
    for (const g of GUIDES) {
      for (const r of g.records) {
        if (r.name === '@') continue;
        expect(TXT_LABEL_RE.test(r.name) || DKIM_LABEL_RE.test(r.name), `${g.slug} ${r.name}`).toBe(true);
      }
    }
  });

  it('MX only appears next to A records, never a CNAME', () => {
    for (const g of GUIDES.filter(needsMx)) {
      expect(g.records.some((r) => r.type === 'A'), g.slug).toBe(true);
      expect(g.records.some((r) => r.type === 'CNAME' && r.name === '@'), g.slug).toBe(false);
    }
  });

  it('TXT names and values pass the real checks', () => {
    const txt = GUIDES.flatMap((g) => g.records.filter((r) => r.type === 'TXT').map((r) => ({ slug: g.slug, ...r })));
    expect(txt.map((t) => t.name)).toEqual(
      expect.arrayContaining(['_atproto', '_discord', '_github-pages-challenge-alice', '_railway-verify', '_git-pages-repository', '_gitlab-pages-verification-code', '@', 'zoho._domainkey']),
    );
    for (const t of txt) expect(validateTxtValue(t.value), t.slug).toEqual({ ok: true });
  });

  it('CNAME, MX and NS targets are valid host names; IPs are documentation addresses only', () => {
    for (const g of GUIDES) {
      for (const r of g.records) {
        if (r.type === 'A') expect(r.value, g.slug).toMatch(/^203\.0\.113\.\d{1,3}$/);
        else if (r.type === 'MX') expect(validateHostname(r.value.split(' ')[1]), g.slug).toEqual({ ok: true });
        else if (r.type !== 'TXT') expect(validateHostname(r.value), g.slug).toEqual({ ok: true });
      }
      for (const ip of allText(g).match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []) expect(ip, g.slug).toMatch(/^203\.0\.113\./);
    }
  });
});

describe('guide text', () => {
  it('never names the providers Podu itself runs on', () => {
    expect(withoutPickedHosts(JSON.stringify(GUIDES))).not.toMatch(OWN_PROVIDERS);
    expect(JSON.stringify(GUIDE_GROUPS)).not.toMatch(OWN_PROVIDERS);
  });

  it('says email (MX) is on request, checked by a person, on a pod using A records', () => {
    const t = JSON.stringify(GUIDES);
    expect(t).not.toMatch(/Add MX records from My Pods/);
    for (const slug of ['improvmx', 'zoho-mail']) {
      const text = allText(guide(slug));
      expect(text, slug).toContain('Email (MX)');
      expect(text, slug).toContain('A person checks each request');
      expect(text, slug).toContain('A records');
    }
    expect(allText(guide('improvmx'))).toMatch(/receiving only/);
  });

  it('request notes help the reviewer; they are not a condition', () => {
    const t = JSON.stringify(GUIDES);
    expect(t).not.toMatch(/say what (the mail is for|you need them for)/);
    for (const slug of ['improvmx', 'zoho-mail', 'nameservers']) expect(allText(guide(slug)), slug).toMatch(/note for the person who checks it/);
  });

  it('ImprovMX: SPF on the pod name once email is approved, in the email panel', () => {
    const g = guide('improvmx');
    expect(g.records).toContainEqual({ name: '@', type: 'TXT', value: 'v=spf1 include:spf.improvmx.com ~all', optional: true });
    expect(allText(g)).toContain('SPF on alice.podu.dev');
    expect(allText(g)).not.toMatch(/can’t add the SPF record/);
  });

  it('pointing steps name the record type (CNAME or A), never a host card to pick', () => {
    for (const g of GUIDES.filter((x) => x.group === 'hosting')) {
      const steps = g.podu.join(' ');
      expect(steps, g.slug).toMatch(/Under Point it, choose (CNAME|A) and /);
      expect(steps, g.slug).not.toMatch(/Point it, pick /);
      const type = g.records.find((r) => r.name === '@' && (r.type === 'A' || r.type === 'CNAME'))!.type;
      expect(steps, g.slug).toContain(`choose ${type} and`);
    }
  });

  it('Replit: one A record and the replit-verify TXT on the pod name, kept for good; own-server pods only', () => {
    const g = guide('replit');
    expect(g.group).toBe('hosting');
    expect(g.records.map((r) => [r.name, r.type])).toEqual([
      ['@', 'A'],
      ['@', 'TXT'],
    ]);
    expect(g.records[1].value).toMatch(/^replit-verify=/);
    const text = allText(g);
    expect(text).toContain('Under Point it, choose A and enter the one address Replit shows.');
    expect(text).toMatch(/one A record/i);
    expect(text).toMatch(/Keep the TXT record/);
    expect(text).toContain('TXT on the pod name');
  });

  it('Search Console: URL prefix works on any pod; the Domain property needs TXT on the pod name, so A records', () => {
    const url = allText(guide('google-search-console'));
    expect(url).toContain('URL prefix');
    expect(url).toMatch(/HTML file/);
    expect(url).not.toMatch(/doesn’t offer/);
    expect(url).toContain('[Domain property guide](/guides/search-console-domain)');
    const domain = guide('search-console-domain');
    expect(domain.group).toBe('verification');
    expect(domain.records).toContainEqual({ name: '@', type: 'TXT', value: expect.stringMatching(/^google-site-verification=/) });
    const text = allText(domain);
    expect(text).toContain('Domain');
    expect(text).toContain('A records');
    expect(text).toContain('[URL-prefix property](/guides/google-search-console)');
  });

  it('Zoho Mail: verification TXT, MX 10/20/50 by request, SPF and a DKIM key in the email panel', () => {
    const g = guide('zoho-mail');
    expect(g.group).toBe('email');
    expect(g.records.filter((r) => r.type === 'MX').map((r) => r.value)).toEqual(['10 mx.zoho.com', '20 mx2.zoho.com', '50 mx3.zoho.com']);
    expect(g.records).toContainEqual({ name: '@', type: 'TXT', value: expect.stringMatching(/^zoho-verification=/) });
    expect(g.records).toContainEqual({ name: '@', type: 'TXT', value: 'v=spf1 include:zoho.com ~all' });
    expect(g.records.find((r) => r.name === 'zoho._domainkey')).toMatchObject({ type: 'TXT' });
    const text = allText(g);
    expect(text).toContain('Add SPF, DMARC and DKIM');
    expect(text).toContain('pick `zoho` as the selector');
    expect(text).toMatch(/data cent(re|er)/);
    expect(text).toContain('TXT on the pod name');
  });

  it('guides link to the HTTPS page where it helps', () => {
    for (const slug of ['own-server', 'replit', 'fly-io']) expect(allText(guide(slug)), slug).toContain('(/guides/https)');
  });

  it('never mentions wildcard certificates: pods have no sub-names to cover', () => {
    expect(JSON.stringify(GUIDES)).not.toMatch(/wildcard/i);
  });

  it('Vercel: copy the value Vercel shows; a TXT on _vercel.podu.dev is added in My Pods', () => {
    const vercel = allText(GUIDES.find((g) => g.slug === 'vercel')!);
    expect(vercel).toContain('Copy the value Vercel shows');
    expect(vercel).toContain('`_vercel.podu.dev`');
    expect(vercel).toContain('tick “Vercel asks for a TXT record on _vercel.podu.dev”');
    expect(vercel).toContain(`We keep it for ${SHARED_TXT_TTL_DAYS} days`);
    expect(vercel).not.toContain('support@podu.dev');
    expect(vercel).not.toContain('cname.vercel-dns.com');
  });

  it('Nameservers: going back to normal records is Point it on the pod page, not a new request', () => {
    const ns = allText(GUIDES.find((g) => g.slug === 'nameservers')!);
    expect(ns).toContain('Under Point it, choose Point it at a host instead');
    expect(ns).not.toMatch(/go back\? Send a new request/i);
  });

  it('Heroku: verified account, the herokudns.com target (not herokuapp.com), HTTPS by ACM', () => {
    const g = guide('heroku');
    expect(g.records).toEqual([{ name: '@', type: 'CNAME', value: expect.stringMatching(/\.herokudns\.com$/) }]);
    const text = allText(g);
    expect(text).toContain('`heroku domains:add alice.podu.dev -a yourapp`');
    expect(text).toMatch(/verified account/);
    expect(text).toContain('`heroku certs:auto:enable`');
    expect(text).toContain('45 to 60 minutes');
  });

  it('GitLab Pages: CNAME to the namespace, the verification TXT from its preset, kept for good', () => {
    const g = guide('gitlab-pages');
    expect(g.records).toEqual([
      { name: '@', type: 'CNAME', value: 'alice.gitlab.io' },
      { name: '_gitlab-pages-verification-code', type: 'TXT', value: expect.stringMatching(/^gitlab-pages-verification-code=/) },
    ]);
    const text = allText(g);
    expect(text).toContain('pick GitLab Pages');
    expect(text).toMatch(/Keep the TXT record/);
    expect(text).toContain('Let’s Encrypt');
  });

  it('Azure Static Web Apps and DigitalOcean: one CNAME, no TXT', () => {
    expect(guide('azure-static-web-apps').records).toEqual([{ name: '@', type: 'CNAME', value: expect.stringMatching(/\.azurestaticapps\.net$/) }]);
    expect(guide('digitalocean').records).toEqual([{ name: '@', type: 'CNAME', value: expect.stringMatching(/\.ondigitalocean\.app$/) }]);
    expect(allText(guide('azure-static-web-apps'))).toContain('Custom domain on other DNS');
    expect(allText(guide('digitalocean'))).toContain('You manage your domain');
  });

  it('the IPv4-only rule holds: no AAAA or IPv6 records offered', () => {
    for (const g of GUIDES) expect(g.records.map((r) => r.type), g.slug).not.toContain('AAAA');
  });
});

describe('record block', () => {
  it('writes full names, quotes TXT values and puts optional records after a comment', () => {
    expect(
      recordBlock([
        { name: '@', type: 'CNAME', value: 'alice.github.io' },
        { name: '_github-pages-challenge-alice', type: 'TXT', value: 'abc', optional: true },
      ]),
    ).toBe('alice.podu.dev   CNAME   alice.github.io\n; optional\n_github-pages-challenge-alice.alice.podu.dev   TXT   "abc"');
  });
});

describe('old /guides#<id> links', () => {
  const OLD = ['vercel', 'netlify', 'github-pages', 'render', 'cloudflare-pages', 'server', 'nameservers'];

  it('covers all 7 old ids, each mapping to a real guide', () => {
    expect(Object.keys(OLD_GUIDE_HASHES).sort()).toEqual([...OLD].sort());
    for (const slug of Object.values(OLD_GUIDE_HASHES)) expect(SLUGS).toContain(slug);
  });

  it('maps each old hash to its guide page', () => {
    expect(oldHashTarget('#vercel')).toBe('/guides/vercel');
    expect(oldHashTarget('#server')).toBe('/guides/own-server');
    expect(oldHashTarget('#nameservers')).toBe('/guides/nameservers');
    for (const id of OLD) expect(oldHashTarget(`#${id}`)).toMatch(/^\/guides\/[a-z0-9-]+$/);
  });

  it('ignores any other hash', () => {
    for (const h of ['', '#', '#nope', '#trouble', '#group-hosting', '#constructor', '#__proto__', '#toString']) {
      expect(oldHashTarget(h)).toBeNull();
    }
  });
});

describe('homelab guide: automatic updates step', () => {
  const step = () => GUIDES.find((g) => g.slug === 'homelab')!.setup.find((x) => x.startsWith('Automatic updates'))!;
  it('the script form sends the token in a Bearer header over HTTPS, never in the URL', () => {
    expect(step()).toContain('curl -H "Authorization: Bearer TOKEN" "https://dash.podu.dev/api/ddns"');
    expect(step()).toMatch(/HTTPS/);
    expect(step()).not.toMatch(/token=|curl -u/);
  });
});
