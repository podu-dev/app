import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKER } from '@/content/site/home/checker-copy';
import { FAQ } from '@/content/site/faq/questions';
import { GUIDES } from '@/content/site/guides/hosts';
import { HTTPS_GUIDE } from '@/content/site/guides/https/content';
import { parseGuideText, plainGuideText, type RichPart } from '@/content/site/guides/rich-text';
import { OLD_GUIDE_HASHES } from '@/content/site/guides/old-hashes';
import { LOOKUP_RESULT } from '@/content/site/lookup/copy';
import { EARLY_ACCESS_NOTE } from '@/lib/launch';
import { LIMIT_ROWS } from '@/content/site/rules/limits';
import { STATUS_LABELS } from '@/components/status-labels';
import { POLICIES } from '@/content/policies';
import { plainText } from '@/content/policies/inline';
import { SECURITY_TXT } from '@/content/policies/security-txt';
import { buildSiteContent, MANIFEST_FILE, SITE_CONTENT_SCHEMA_VERSION } from '@/content/site-export';
import { OWN_PROVIDERS, withoutPickedHosts } from '../helpers/own-providers';

const run = (args: string[]) => execFileSync(process.execPath, ['scripts/site-content.mts', ...args], { cwd: process.cwd(), stdio: 'pipe' });
const joined = (parts: RichPart[]) => parts.map((p) => p.text).join('');

type Manifest = { schemaVersion: number; files: { name: string; bytes: number; sha256: string }[] };

describe('npm run site:content', () => {
  let first: string;
  let second: string;
  const read = (file: string) => readFileSync(join(first, file), 'utf8');
  const json = <T = Record<string, unknown>>(file: string) => JSON.parse(read(file)) as T;

  beforeAll(() => {
    first = mkdtempSync(join(tmpdir(), 'podu-site-a-'));
    second = mkdtempSync(join(tmpdir(), 'podu-site-b-'));
    run(['--out', first]);
    run(['--out', second]);
  });
  afterAll(() => {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  });

  it('writes exactly the files in the manifest, with matching sizes and hashes', () => {
    const manifest = json<Manifest>(MANIFEST_FILE);
    expect(manifest.schemaVersion).toBe(SITE_CONTENT_SCHEMA_VERSION);
    const names = manifest.files.map((f) => f.name);
    expect(names).toEqual([...names].sort());
    expect(readdirSync(first).sort()).toEqual([...names, MANIFEST_FILE].sort());
    expect(names).toEqual(['checker.json', 'faq.json', 'guides.json', 'home.json', 'lookup.json', 'policies.json', 'rules.json', 'security.txt', 'site.json']);
    for (const f of manifest.files) {
      const content = readFileSync(join(first, f.name));
      expect(content.length).toBe(f.bytes);
      expect(createHash('sha256').update(content).digest('hex')).toBe(f.sha256);
    }
  });

  it('is deterministic: two runs give byte-identical files, the same as buildSiteContent()', () => {
    const built = buildSiteContent();
    for (const name of readdirSync(first)) {
      const a = readFileSync(join(first, name), 'utf8');
      expect(readFileSync(join(second, name), 'utf8')).toBe(a);
      expect(built.get(name)).toBe(a);
    }
  });

  it('writes JSON with sorted keys, two-space indent and a trailing newline', () => {
    const sorted = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;
    for (const name of readdirSync(first).filter((n) => n.endsWith('.json'))) {
      const text = read(name);
      expect(text).toBe(`${JSON.stringify(sorted(JSON.parse(text)), null, 2)}\n`);
    }
  });

  it('security.txt is the app’s own', () => {
    expect(read('security.txt')).toBe(SECURITY_TXT);
  });

  it('policies.json has every policy in site order, with the same text as the pages', () => {
    type Block = { type: 'paragraph'; parts: RichPart[] } | { type: 'list'; items: RichPart[][] };
    type Entry = { slug: string; title: string; summary: RichPart[]; sections: { id: string; heading: string; blocks: Block[] }[] };
    const { policies } = json<{ policies: Entry[] }>('policies.json');
    expect(policies.map((p) => p.slug)).toEqual(POLICIES.map((p) => p.slug));
    POLICIES.forEach((p, i) => {
      const e = policies[i];
      expect(e.title).toBe(p.title);
      expect(joined(e.summary)).toBe(plainText(p.summary));
      expect(e.sections.map((s) => s.id)).toEqual(p.sections.map((s) => s.id));
      p.sections.forEach((s, j) =>
        s.blocks.forEach((b, k) => {
          const out = e.sections[j].blocks[k];
          if (typeof b === 'string') expect(out.type === 'paragraph' && joined(out.parts)).toBe(plainText(b));
          else expect(out.type === 'list' && out.items.map(joined)).toEqual(b.list.map(plainText));
        }),
      );
    });
  });

  it('guides.json has every guide in order, plus the HTTPS guide, with the same text', () => {
    type Entry = { slug: string; title: string; summary: RichPart[]; setup: RichPart[][]; troubleshooting: RichPart[][]; recordBlock: string };
    const file = json<{ guides: Entry[]; https: { title: string; troubleshooting: RichPart[][] } }>('guides.json');
    expect(file.guides).toHaveLength(GUIDES.length);
    expect(file.guides.map((g) => g.slug)).toEqual(GUIDES.map((g) => g.slug));
    GUIDES.forEach((g, i) => {
      const e = file.guides[i];
      expect(e.title).toBe(g.title);
      expect(joined(e.summary)).toBe(plainGuideText(g.summary));
      expect(e.setup.map(joined)).toEqual(g.setup.map(plainGuideText));
      expect(e.troubleshooting.map(joined)).toEqual(g.troubleshooting.map(plainGuideText));
    });
    expect(file.https.title).toBe(HTTPS_GUIDE.title);
    expect(file.https.troubleshooting.map(joined)).toEqual(HTTPS_GUIDE.troubleshooting.map(plainGuideText));
  });

  it('faq.json and rules.json carry every question and limit', () => {
    const faq = json<{ items: { id: string; a: RichPart[][] }[] }>('faq.json');
    expect(faq.items.map((f) => f.id)).toEqual(FAQ.map((f) => f.id));
    expect(faq.items.map((f) => f.a.map(joined))).toEqual(FAQ.map((f) => f.a.map(plainText)));
    const rules = json<{ limits: { what: string; limit: RichPart[] }[] }>('rules.json');
    expect(rules.limits.map((r) => [r.what, joined(r.limit)])).toEqual(LIMIT_ROWS.map((r) => [r.what, plainText(r.limit)]));
  });

  it('checker.json and lookup.json carry the checker and lookup result words', () => {
    expect(json('checker.json')).toEqual(CHECKER);
    expect(json<{ networkError: string }>('checker.json').networkError).toBe("We couldn’t check that right now. Try again.");
    const lookup = json<{ result: unknown; statusLabels: unknown }>('lookup.json');
    expect(lookup.result).toEqual(LOOKUP_RESULT);
    expect(lookup.statusLabels).toEqual(STATUS_LABELS);
    // Every public status maps to a chip word.
    for (const chip of Object.values(LOOKUP_RESULT.chip)) expect(STATUS_LABELS[chip]).toBeTruthy();
  });

  it('site.json carries the early-access note and no pre-launch fields', () => {
    const site = json<Record<string, unknown>>('site.json');
    expect(site.earlyAccessNote).toBe(EARLY_ACCESS_NOTE);
    expect(Object.keys(site).filter((k) => k.startsWith('prelaunch'))).toEqual([]);
  });

  it('guides.json carries the old /guides#<id> map, each pointing at a real guide', () => {
    const guides = json<{ oldHashes: Record<string, string>; guides: { slug: string }[] }>('guides.json');
    expect(guides.oldHashes).toEqual(OLD_GUIDE_HASHES);
    const slugs = new Set(guides.guides.map((g) => g.slug));
    for (const slug of Object.values(guides.oldHashes)) expect(slugs.has(slug), slug).toBe(true);
  });

  it('policies.json abuseReport has the form link label and the /report description; lookup reports go to /report', () => {
    const { abuseReport } = json<{ abuseReport: { formLink: string; page: { description: string } } }>('policies.json');
    expect(abuseReport.formLink).toBe('Open the report form');
    expect(abuseReport.page.description).toMatch(/^Report a podu\.dev pod/);
    const lookup = json<{ result: { report: { href: string; hash: string } } }>('lookup.json');
    expect(lookup.result.report).toMatchObject({ href: 'https://dash.podu.dev/report?pod=', hash: '' });
    expect(json<{ reportLink: { href: string } }>('rules.json').reportLink.href).toBe('https://dash.podu.dev/report');
  });

  it('keeps schema version 1 (the additions are new fields only)', () => {
    expect(json<Manifest>(MANIFEST_FILE).schemaVersion).toBe(1);
  });

  it('names none of Podu’s own providers in any file', () => {
    for (const name of readdirSync(first)) {
      // The brand examples in the request rule name brands, not providers Podu runs on.
      expect(withoutPickedHosts(read(name).replaceAll('(for example Microsoft, Google or GitHub)', '')), name).not.toMatch(OWN_PROVIDERS);
    }
  });

  it('has no timestamps', () => {
    for (const name of readdirSync(first)) expect(read(name), name).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?!:00\.000Z)/);
  });

  it('fails with a usage line when no output is given', () => {
    expect(() => run([])).toThrow(/Usage: npm run site:content/);
  });
});

describe('parseGuideText', () => {
  it('splits code, the example pod and on-site links; other link syntax stays text', () => {
    expect(parseGuideText('Run `dig alice.podu.dev` on alice.podu.dev, see [Rules](/rules), not [x](//evil.example) or [y](https://a.example).')).toEqual([
      { kind: 'text', text: 'Run ' },
      { kind: 'code', text: 'dig alice.podu.dev' },
      { kind: 'text', text: ' on ' },
      { kind: 'pod', name: 'alice', text: 'alice.podu.dev' },
      { kind: 'text', text: ', see ' },
      { kind: 'link', text: 'Rules', href: '/rules' },
      { kind: 'text', text: ', not [x](//evil.example) or [y](https://a.example).' },
    ]);
    expect(parseGuideText('')).toEqual([]);
  });
});
