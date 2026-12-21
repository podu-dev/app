import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';

vi.mock('@/lib/recaptcha-client', () => ({ preloadRecaptcha: vi.fn(), getV3Token: vi.fn(), renderV2: vi.fn() }));

import ReportPage, { metadata as reportMeta } from '@/app/(slim)/report/page';
import { prefillPod } from '@/app/(slim)/report/report-check';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('/report (public on the dashboard: no sign-in, reCAPTCHA)', () => {
  it('is noindex, with its own title and a canonical of /report', () => {
    expect(reportMeta.robots).toEqual({ index: false, follow: false });
    expect(reportMeta.title).toBe('Report a pod');
    expect(reportMeta.alternates?.canonical).toBe('/report');
  });

  it('server-renders the heading, the note, the empty form and the email alternative', () => {
    const d = new DOMParser().parseFromString(renderToString(<ReportPage />), 'text/html');
    expect(d.querySelector('h1')?.textContent).toBe('Report a pod');
    expect(d.body.textContent).toContain("You don't need an account. Reports stay private.");
    expect((d.getElementById('r-pod') as HTMLInputElement).value).toBe('');
    expect(d.body.textContent).toContain('abuse@podu.dev');
    // The line links to how reports are handled, never to GitHub.
    expect(d.querySelector('a[href="https://www.podu.dev/abuse#what-happens"]')?.textContent).toBe('what happens after you report');
    expect(d.querySelector('a[href*="github.com"]')).toBeNull();
    expect([...d.querySelectorAll('aside h2')].at(-1)?.textContent).toBe('Prefer email?');
    expect([...d.querySelectorAll('aside p')].map((p) => p.textContent)).toContain('Write to abuse@podu.dev. Read what happens after you report.');
    expect(d.querySelector('a[href="mailto:abuse@podu.dev"]')?.textContent).toBe('abuse@podu.dev');
  });

  it('prefills a valid ?pod= (normalised), ignores an invalid one', async () => {
    window.history.replaceState(null, '', '/report?pod=Alice.podu.dev');
    const { unmount } = render(<ReportPage />);
    await waitFor(() => expect(screen.getByLabelText('Pod address')).toHaveValue('alice'));
    unmount();
    window.history.replaceState(null, '', '/report?pod=%3Cscript%3E');
    render(<ReportPage />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByLabelText('Pod address')).toHaveValue('');
  });
});

describe('/report layout', () => {
  const doc = () => new DOMParser().parseFromString(renderToString(<ReportPage />), 'text/html');

  it('slim header with the wordmark (to /) and "Sign in", the page in main#main, no www home link', () => {
    const d = doc();
    expect(d.querySelector('header a[href="/"][aria-label="Podu"]')).not.toBeNull();
    expect(d.querySelector('header a[href="/signin"]')?.textContent).toBe('Sign in');
    expect(d.querySelector('main#main h1')?.textContent).toBe('Report a pod');
    expect(d.querySelector('a[href="https://www.podu.dev/"]')).toBeNull();
  });

  it('#report lands on the form, not on the notes beside it (links from www and the policies)', () => {
    const d = doc();
    const target = d.getElementById('report');
    expect(target).not.toBeNull();
    expect(target!.querySelector('form[aria-label="Report a pod"]')).not.toBeNull();
    expect(target!.closest('aside')).toBeNull();
    expect(d.querySelectorAll('#report')).toHaveLength(1);
  });

  it('the form is a named panel; the side column names itself and holds "What happens next" and "Prefer email?"', () => {
    const d = doc();
    expect(d.querySelector('form[aria-label="Report a pod"]')).not.toBeNull();
    const aside = d.querySelector('aside[aria-label="About reports"]')!;
    expect([...aside.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['What happens next', 'Prefer email?']);
  });

  it('details and email carry their hints; the email says it is optional', () => {
    const d = doc();
    expect(d.getElementById('r-details')?.getAttribute('aria-describedby')).toBe('r-details-hint');
    expect(d.getElementById('r-details-hint')?.textContent).toMatch(/Don.t send passwords/);
    expect(d.getElementById('r-email')?.getAttribute('aria-describedby')).toBe('r-email-hint');
    expect(d.querySelector('label[for="r-email"]')?.textContent).toBe('Your email (optional)');
  });
});

describe('prefillPod', () => {
  it('keeps only valid pod names', () => {
    expect(prefillPod('Secure-Login')).toBe('secure-login');
    expect(prefillPod('alice.podu.dev')).toBe('alice');
    for (const bad of [null, undefined, '', '-x', 'a.b', 'x'.repeat(64), '<script>', 'a b']) expect(prefillPod(bad), String(bad)).toBe('');
  });
});
