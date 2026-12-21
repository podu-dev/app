import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { POLICIES, security, terms, type Policy } from '@/content/policies';
import { SITE_ORIGIN } from '@/content/policies/contacts';
import { absoluteHref, formatDate, parseInline, plainText } from '@/content/policies/inline';
import { toMarkdown } from '@/content/policies/markdown';
import { SITE_URL } from '@/lib/seo';

const texts = (p: Policy) => [p.summary, ...p.sections.flatMap((s) => s.blocks.flatMap((b) => (typeof b === 'string' ? [b] : b.list)))];

describe('inline markup', () => {
  it('splits [text](url) links from text, and nothing else is markup', () => {
    expect(parseInline('See [Terms](/terms) and *this* or [x] (y).')).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'link', text: 'Terms', href: '/terms' },
      { kind: 'text', text: ' and *this* or [x] (y).' },
    ]);
    expect(plainText('Email [a@podu.dev](mailto:a@podu.dev).')).toBe('Email a@podu.dev.');
  });

  it('makes on-site links absolute and leaves others alone', () => {
    expect(absoluteHref('/abuse', '/terms')).toBe('https://www.podu.dev/abuse');
    expect(absoluteHref('#appeals', '/abuse')).toBe('https://www.podu.dev/abuse#appeals');
    expect(absoluteHref('mailto:abuse@podu.dev', '/abuse')).toBe('mailto:abuse@podu.dev');
    expect(absoluteHref('https://policies.google.com/terms', '/privacy')).toBe('https://policies.google.com/terms');
  });

  it('formats dates without the runtime locale', () => {
    expect(formatDate('2026-11-18')).toBe('18 November 2026');
    expect(() => formatDate('18/11/2026')).toThrow();
  });

  it('uses the same origin as the site', () => {
    expect(SITE_ORIGIN).toBe(SITE_URL);
  });
});

describe('toMarkdown', () => {
  it.each(POLICIES.map((p) => [p.slug, p] as const))('%s: title, date, summary, every heading and the licence line', (_slug, p) => {
    const md = toMarkdown(p);
    expect(md.startsWith(`# ${p.title}\n\nLast updated: 21 December 2026\n\n> `)).toBe(true);
    for (const s of p.sections) expect(md).toContain(`\n## ${s.heading}\n`);
    const source = '[github.com/podu-dev/app](https://github.com/podu-dev/app)' + (p.slug === 'security' ? ' (SECURITY.md)' : '');
    expect(md).toContain(`This policy is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source: ${source}.`);
    expect(md).not.toContain('podu-dev/register');
    expect(md).toContain(`(https://www.podu.dev/${p.slug})`);
    expect(md.endsWith('\n')).toBe(true);
  });

  it.each(POLICIES.map((p) => [p.slug, p] as const))('%s: carries the same text as the page, with absolute links', (_slug, p) => {
    const md = toMarkdown(p);
    for (const t of texts(p)) {
      const converted = parseInline(t)
        .map((part) => (part.kind === 'link' ? `[${part.text}](${absoluteHref(part.href, `/${p.slug}`)})` : part.text))
        .join('');
      expect(md).toContain(converted);
    }
    // No relative links survive.
    expect(md).not.toMatch(/\]\((\/|#)/);
  });

  it('turns list blocks into Markdown bullets and relative links into absolute ones', () => {
    const md = toMarkdown(terms);
    expect(md).toContain('- You must be at least 13 years old. If you are under 18, you need a parent’s or guardian’s permission to use Podu.');
    expect(md).toContain('[Acceptable Use Policy](https://www.podu.dev/acceptable-use)');
    expect(md).toContain('[Abuse, takedowns and appeals](https://www.podu.dev/abuse#appeals)');
  });
});

describe('checked-in SECURITY.md', () => {
  it('is the generated security policy (regenerate with npm run security:md)', () => {
    expect(readFileSync(join(process.cwd(), 'SECURITY.md'), 'utf8')).toBe(toMarkdown(security));
  });
});

describe('npm run security:md', () => {
  it('--out writes only SECURITY.md, the security policy with its page and security.txt links', () => {
    const out = mkdtempSync(join(tmpdir(), 'podu-security-'));
    try {
      execFileSync(process.execPath, ['scripts/security-md.mts', '--out', out], { cwd: process.cwd(), stdio: 'pipe' });
      expect(readdirSync(out)).toEqual(['SECURITY.md']);
      const md = readFileSync(join(out, 'SECURITY.md'), 'utf8');
      expect(md).toBe(toMarkdown(security));
      expect(md).toContain('(https://www.podu.dev/security)');
      expect(md).toContain('(https://www.podu.dev/.well-known/security.txt)');
      expect(md).toContain('mailto:security@podu.dev');
      expect(md).not.toContain('podu-dev/register');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('with no --out writes SECURITY.md in the current folder', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'podu-security-cwd-'));
    try {
      execFileSync(process.execPath, [join(process.cwd(), 'scripts/security-md.mts')], { cwd, stdio: 'pipe' });
      expect(readFileSync(join(cwd, 'SECURITY.md'), 'utf8')).toBe(toMarkdown(security));
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
