/** Guide markup links (src/content/site/guides/rich-text.ts), as the static site renders them. Was tests/ui/https-guide. */
import { describe, expect, it } from 'vitest';
import { parseGuideText } from '@/content/site/guides/rich-text';
import { GUIDES } from '@/content/site/guides/hosts';

const hrefs = (text: string) => parseGuideText(text).flatMap((p) => (p.kind === 'link' ? [p.href] : []));

describe('guide text links', () => {
  it('[text](/path) is an internal link; anything else, and link syntax inside code, stays text', () => {
    const parts = parseGuideText('See [the HTTPS page](/guides/https), not [this](https://evil.example) or `[code](/x)`.');
    expect(parts.filter((p) => p.kind === 'link')).toEqual([{ kind: 'link', text: 'the HTTPS page', href: '/guides/https' }]);
    expect(parts.find((p) => p.kind === 'code')).toEqual({ kind: 'code', text: '[code](/x)' });
    expect(parts.map((p) => p.text).join('')).toContain('[this](https://evil.example)');
  });

  it('never links outside Podu: protocol-relative, backslash and script URLs stay text, wherever they sit', () => {
    for (const bad of [
      '[x](//evil.com)',
      '`c`[x](//evil.com)',
      'alice.podu.dev[x](//evil.com)',
      '[a](/ok)[x](//evil.com)',
      '[x](/\\evil.com)',
      'see [x](/\\evil.com) here',
      '[x](javascript:alert(1))',
      '[x](https://evil.com)',
    ]) {
      expect(hrefs(bad).filter((h) => h !== '/ok'), bad).toEqual([]);
    }
    // A same-site path, even with encoded slashes, is still a path on this site.
    expect(hrefs('[x](/%2F%2Fevil.com)')).toEqual(['/%2F%2Fevil.com']);
  });

  it('card summaries carry no links (a card is already one link)', () => {
    for (const g of GUIDES) expect(g.summary, g.slug).not.toMatch(/\]\(/);
  });
});
