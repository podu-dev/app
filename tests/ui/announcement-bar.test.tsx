import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnnouncementBar } from '@/components/announcements/announcement-bar';
import type { PublicAnnouncement } from '@/lib/announcements/public';

const SEED: PublicAnnouncement = {
  id: 1,
  kind: 'bar',
  tone: 'info',
  title: 'Podu opens on 9 February 2027.',
  body: 'You can look around; claiming opens on launch day.',
  linkText: null,
  linkUrl: null,
  showOnce: false,
  version: 1,
};
const TODAY = 'Podu opens on 9 February 2027. You can look around; claiming opens on launch day.';
const css = readFileSync('src/components/announcements/announcement-bar.module.css', 'utf8');

const bar = (a: Partial<PublicAnnouncement> = {}) => {
  render(<AnnouncementBar announcement={{ ...SEED, ...a }} />);
  return screen.getByRole('complementary', { name: 'Announcement' });
};

describe('AnnouncementBar', () => {
  it('the seed bar reads exactly as the launch bar did: bold title, then the text; a static note with a calendar icon', () => {
    const aside = bar();
    expect(aside.textContent).toBe(TODAY);
    expect(aside.querySelector('b')).toHaveTextContent('Podu opens on 9 February 2027.');
    expect(aside).toHaveAttribute('data-launch-bar');
    expect(aside).toHaveAttribute('data-tone', 'info');
    expect(aside.querySelector('[role="status"], [aria-live]')).toBeNull();
    const svg = aside.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(aside.querySelector('a')).toBeNull();
  });

  it('text is text: markup in a title or body shows literally', () => {
    const aside = bar({ title: '<b>bold</b> & <script>x</script>', body: '<i>no</i>' });
    expect(aside.querySelector('b')!.textContent).toBe('<b>bold</b> & <script>x</script>');
    expect(aside.querySelectorAll('b')).toHaveLength(1);
    expect(aside.querySelector('script, i')).toBeNull();
    expect(aside).toHaveTextContent('<i>no</i>');
  });

  it('warning: its own class and the alert icon (a different picture from info)', () => {
    const info = bar().querySelector('svg')!.innerHTML;
    document.body.innerHTML = '';
    const aside = bar({ tone: 'warning' });
    expect(aside).toHaveAttribute('data-tone', 'warning');
    expect(aside.className).toMatch(/warning/);
    expect(aside.querySelector('svg')!.innerHTML).not.toBe(info);
    expect(css).toMatch(/\.warning\s*\{[^}]*var\(--warn-bg\)/);
  });

  it('phones show the title only: the text is visually hidden there but still read', () => {
    const aside = bar();
    const text = [...aside.querySelectorAll('span')].find((e) => e.textContent?.trim() === SEED.body)!;
    expect(text).toBeDefined();
    expect(text).not.toHaveAttribute('aria-hidden');
    expect(text.className).toMatch(/body/);
    // Visually hidden by default (phones), shown from the wide layout up.
    expect(css).toMatch(/\.body\s*\{[^}]*clip/);
    expect(css).toMatch(/@media \(min-width: 820px\)[\s\S]*\.body\s*\{[^}]*position: static/);
  });

  it('no text: just the title, no stray space', () => {
    const aside = bar({ body: '' });
    expect(aside.textContent).toBe('Podu opens on 9 February 2027.');
  });

  it('a link: same tab; noopener only for addresses outside podu.dev; a 44 px target on phones', () => {
    const own = bar({ linkText: 'Read the rules', linkUrl: 'https://www.podu.dev/rules' });
    const a = own.querySelector('a')!;
    expect(a).toHaveTextContent('Read the rules');
    expect(a).toHaveAttribute('href', 'https://www.podu.dev/rules');
    expect(a).not.toHaveAttribute('target');
    expect(a).not.toHaveAttribute('rel');
    document.body.innerHTML = '';
    const ext = bar({ linkText: 'Status', linkUrl: 'https://status.example.org/' }).querySelector('a')!;
    expect(ext).toHaveAttribute('rel', 'noopener');
    expect(ext).not.toHaveAttribute('target');
    document.body.innerHTML = '';
    const lookalike = bar({ linkText: 'x', linkUrl: 'https://evilpodu.dev/' }).querySelector('a')!;
    expect(lookalike).toHaveAttribute('rel', 'noopener');
    expect(css).toMatch(/\.link\s*\{[^}]*min-height: 44px/);
  });

  it('on phones a long link wraps inside the bar (no sideways scroll); from 820 px the bar keeps its one-line height', () => {
    const [phone, rest] = css.split('@media (min-width: 820px) {');
    const wide = rest.slice(0, rest.indexOf('\n}\n'));
    const rule = (sheet: string, sel: string) => sheet.match(new RegExp(`\\.${sel} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule(phone, 'text')).toMatch(/flex-wrap: wrap/);
    expect(rule(phone, 'line')).toMatch(/flex: 1 1 12rem/);
    expect(rule(phone, 'link')).toMatch(/white-space: normal/);
    expect(rule(phone, 'link')).toMatch(/overflow-wrap: anywhere/);
    expect(rule(phone, 'link')).toMatch(/min-height: 44px/);
    expect(rule(phone, 'link')).not.toMatch(/nowrap/);
    expect(rule(wide, 'text')).toMatch(/flex-wrap: nowrap/);
    expect(rule(wide, 'text')).toMatch(/height: 36px/);
    expect(rule(wide, 'line')).toMatch(/text-overflow: ellipsis/);
    expect(rule(wide, 'link')).toMatch(/white-space: nowrap/);
  });

  it('a half link (text without address) is not drawn', () => {
    expect(bar({ linkText: 'x', linkUrl: null }).querySelector('a')).toBeNull();
  });
});
