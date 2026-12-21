import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnnouncementPopup } from '@/components/announcements/announcement-popup';
import type { PublicAnnouncement } from '@/lib/announcements/public';

const SEED: PublicAnnouncement = {
  id: 2,
  kind: 'popup',
  tone: 'info',
  title: 'Podu opens on 9 February 2027',
  body: 'You can look around; claiming opens on launch day.',
  linkText: null,
  linkUrl: null,
  showOnce: true,
  version: 1000,
};
const KEY = 'podu-announcement-2-1000';

const showModal = vi.fn(function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
});

beforeEach(() => {
  window.localStorage.clear();
  showModal.mockClear();
  HTMLDialogElement.prototype.showModal = showModal;
  vi.restoreAllMocks();
});

const popup = (a: Partial<PublicAnnouncement> = {}, storageKey = KEY) => render(<AnnouncementPopup announcement={{ ...SEED, ...a }} storageKey={storageKey} />);
const close = (c: HTMLElement) => fireEvent(c.querySelector('dialog')!, new Event('close'));
const settle = () => new Promise((r) => setTimeout(r, 400));

describe('AnnouncementPopup', () => {
  it('opens once the page has loaded and is idle, with the seed words, a kicker and one Close button', async () => {
    popup();
    expect(showModal).not.toHaveBeenCalled(); // not in the same stretch as the first paint and hydration
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
    const dialog = screen.getByRole('dialog', { name: 'Podu opens on 9 February 2027' });
    expect(dialog.querySelector('h2')).toHaveTextContent('Podu opens on 9 February 2027');
    expect(dialog).toHaveTextContent('You can look around; claiming opens on launch day.');
    expect(dialog).toHaveTextContent('Announcement');
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Close']);
    expect(buttons[0]).toHaveAttribute('type', 'submit');
    expect(buttons[0].closest('form')).toHaveAttribute('method', 'dialog');
    expect(readFileSync('src/components/button.module.css', 'utf8')).toMatch(/\.primary, [^{]*\{[^}]*min-height: 44px/);
  });

  it('focus lands on Close even when the popup has a link, as in a browser (showModal focuses the first focusable)', async () => {
    // A browser's showModal moves focus to the first focusable element unless one carries the autofocus attribute;
    // React's autoFocus is a focus() call at mount, while the dialog is still closed, so it does not count.
    showModal.mockImplementationOnce(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
      (this.querySelector('[autofocus], a[href], button') as HTMLElement | null)?.focus();
    });
    popup({ linkText: 'Read the rules', linkUrl: 'https://www.podu.dev/rules' });
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('warning: the "Important" kicker', async () => {
    popup({ tone: 'warning' });
    expect(screen.getByRole('dialog', { hidden: true })).toHaveTextContent('Important');
  });

  it('show once: closing remembers it under its key, so it does not open again', async () => {
    const first = popup();
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
    close(first.container);
    expect(window.localStorage.getItem(KEY)).toBe('1');
    first.unmount();
    popup();
    await settle();
    expect(showModal).toHaveBeenCalledTimes(1);
  });

  it('an edit (a new version, so a new key) shows it once more', async () => {
    window.localStorage.setItem(KEY, '1');
    popup({ version: 2000 }, 'podu-announcement-2-2000');
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
  });

  it('not show once: always opens, and closing stores nothing', async () => {
    window.localStorage.setItem(KEY, '1');
    const p = popup({ showOnce: false });
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
    window.localStorage.clear();
    close(p.container);
    expect(window.localStorage.length).toBe(0);
  });

  it('storage that throws is harmless: it opens, and closing does not crash', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const p = popup();
    await waitFor(() => expect(showModal).toHaveBeenCalledTimes(1));
    expect(() => close(p.container)).not.toThrow();
  });

  it('leaving the page before it opens cancels it', async () => {
    const { unmount } = popup();
    unmount();
    await settle();
    expect(showModal).not.toHaveBeenCalled();
  });

  it('text is text, and an optional link opens in the same tab', async () => {
    popup({ title: '<b>hi</b>', body: '<i>x</i>', linkText: 'Read more', linkUrl: 'https://www.podu.dev/rules' });
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(dialog.querySelector('h2')!.textContent).toBe('<b>hi</b>');
    expect(dialog.querySelector('h2 b, i')).toBeNull();
    const a = screen.getByRole('link', { name: 'Read more', hidden: true });
    expect(a).toHaveAttribute('href', 'https://www.podu.dev/rules');
    expect(a).not.toHaveAttribute('target');
  });
});
