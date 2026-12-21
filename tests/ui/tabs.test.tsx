import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Tabs } from '@/components/ui/tabs';

const css = readFileSync('src/components/ui/tabs.module.css', 'utf8');
const phone = css.slice(css.indexOf('@media (max-width: 519px)'));
const ITEMS = [
  { key: 'a', label: 'All', href: '?' },
  { key: 'b', label: 'Needs attention', href: '?s=b', count: 3 },
];

describe('Tabs', () => {
  it('by default the tabs share the row on phones (few tabs, e.g. My requests)', () => {
    render(<Tabs items={ITEMS} current="a" label="Filter" />);
    expect(screen.getByRole('navigation', { name: 'Filter' }).className).not.toMatch(/scroll/);
    expect(phone).toMatch(/\.tab \{[^}]*flex: 1 1 0/);
  });

  it('`scroll`: many tabs keep their width and the row scrolls sideways in its own box on phones', () => {
    render(<Tabs items={ITEMS} current="b" label="Filter" scroll />);
    const nav = screen.getByRole('navigation', { name: 'Filter' });
    expect(nav.className).toMatch(/scroll/);
    expect(css).toMatch(/^\.tabs \{[^}]*overflow-x: auto; overflow-y: hidden/m);
    // The sr-only counts are absolutely positioned: the scroller must contain them, or the page scrolls sideways.
    expect(css).toMatch(/^\.tabs \{[^}]*position: relative/m);
    expect(phone).toMatch(/\.scroll \.tab \{[^}]*flex: 0 0 auto[^}]*white-space: nowrap/);
    expect(phone).not.toMatch(/\.scroll \.tab \{[^}]*min-height/); // keeps the 44 px of .tab
    expect(screen.getByRole('link', { name: 'Needs attention 3' })).toHaveAttribute('aria-current', 'page');
  });
});
