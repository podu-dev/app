import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { cleanup as cleanupRender, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MailStatus } from '@/lib/mail/connection';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  getDeps: vi.fn(() => ({ db: {} })),
  status: null as unknown,
  oneDrive: { filesAllowed: false, run: null } as unknown,
}));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: h.getDeps }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/lib/mail/connection', () => ({
  getMailStatus: vi.fn(async () => {
    if (h.status instanceof Error) throw h.status;
    return h.status;
  }),
}));

vi.mock('@/lib/admin/onedrive-status', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/onedrive-status')>()),
  readOneDriveFacts: vi.fn(async () => {
    if (h.oneDrive instanceof Error) throw h.oneDrive;
    return h.oneDrive;
  }),
}));

import MailPage, { generateMetadata } from '@/app/(dash)/admin/mail/page';

const base: MailStatus = { state: 'not_connected', problem: null, mailbox: null, expectedMailbox: 'hello@podu.dev', connectedAt: null, lastOkAt: null, lastErrorAt: null, lastErrorCode: null, sendAsDenied: false, failing: false, linked: false, authUrlMissing: false };
// A connected or needs-reconnect state has a row unless a test says otherwise.
const status = (o: Partial<MailStatus>) => {
  const linked = o.state === 'connected' || o.state === 'needs_reconnect';
  h.status = { ...base, linked, ...(linked ? { mailbox: 'hello@podu.dev' } : {}), ...o };
};
const load = (sp: Record<string, string> = {}) => MailPage({ searchParams: Promise.resolve(sp) });
const SEND_AS = 'Exchange must allow sending from aliases: Set-OrganizationConfig -SendFromAliasEnabled $true';

beforeEach(() => {
  h.session = { user: { id: 1, login: 'boss' } };
  h.getDeps.mockClear();
  h.oneDrive = { filesAllowed: false, run: null };
  status({});
  setFakeAdmins(1);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Admin › Email page', () => {
  it('sign-in for no session, notFound() for a non-admin; nothing else is read', async () => {
    h.session = null;
    await expect(load()).rejects.toThrow(/^NEXT_REDIRECT \/signin\?callbackUrl=%2Fadmin%2Fmail/);
    h.session = { user: { id: 2, login: 'someone' } };
    await expect(load()).rejects.toThrow('NEXT_NOT_FOUND');
    // Only the admins lookup for the signed-in account; nothing the page shows is read.
    expect(h.getDeps).toHaveBeenCalledTimes(1);
  });

  it('is noindex, titled Admin: Email for an admin; the section menu comes from the admin layout, not the page', async () => {
    expect(await generateMetadata()).toMatchObject({ title: 'Admin: Email', robots: { index: false, follow: false } });
    render(await load());
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Email');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Outlook connection');
    expect(screen.queryByRole('navigation', { name: 'Admin sections' })).toBeNull();
  });

  it('not connected: a Connect Outlook form that posts to the connect route; no test or disconnect', async () => {
    render(await load());
    expect(screen.getByText('Not connected', { selector: '[data-tone]' })).toBeInTheDocument();
    expect(screen.getByText('No mail is sent until hello@podu.dev is connected.')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Connect Outlook' });
    expect(btn).toHaveAttribute('type', 'submit');
    const form = btn.closest('form')!;
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('action', '/api/admin/mail/connect');
    expect(screen.queryByRole('button', { name: /^Send test email/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.getByText('Sign in as hello@podu.dev when Microsoft asks.')).toBeInTheDocument();
    // No connection: no "Connected since" fact.
    expect(screen.queryByText('Connected since')).toBeNull();
  });

  it('GRAPH_MAILBOX changed (mailbox_differs): the stored mailbox is shown as a fact, every instruction names the new one', async () => {
    status({ state: 'not_connected', problem: 'mailbox_differs', linked: true, mailbox: 'old@podu.dev', expectedMailbox: 'new@podu.dev' });
    render(await load({ result: 'wrong_mailbox' }));
    expect(screen.getByText('The connected mailbox differs from GRAPH_MAILBOX, so no mail is sent. Connect again as new@podu.dev.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in as new@podu.dev. That account was not saved.');
    expect(screen.getByText('Sign in as new@podu.dev when Microsoft asks.')).toBeInTheDocument();
    expect(screen.getByText('Connected mailbox').nextElementSibling).toHaveTextContent('old@podu.dev');
    expect(screen.queryByText(/Sign in as old@/)).toBeNull();
    expect(screen.queryByText(/until old@/)).toBeNull();
  });

  it('connected but the last send failed: a danger notice with the code, warning chip', async () => {
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z', failing: true, lastErrorCode: 'invalid_client', lastErrorAt: '2027-03-01T12:00:00.000Z' });
    render(await load());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Connected, but the last send failed (invalid_client).');
    expect(alert).toHaveAttribute('data-tone', 'bad');
    expect(screen.getByText('Connected', { selector: '[data-tone]' })).toHaveAttribute('data-tone', 'warn');
  });

  it('connected: mailbox, since, last send OK and last failure; Reconnect, Send test mail and Disconnect', async () => {
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z', lastOkAt: '2027-03-01T12:00:00.000Z', lastErrorAt: '2027-02-20T09:30:00.000Z', lastErrorCode: 'http_503' });
    render(await load());
    expect(screen.getByText('Connected', { selector: '[data-tone]' })).toBeInTheDocument();
    expect(screen.getByText('Sending as hello@podu.dev since 1 Feb 2027, 08:00 UTC.')).toBeInTheDocument();
    expect(screen.getByText('Last send OK').nextElementSibling).toHaveTextContent('1 Mar 2027, 12:00 UTC');
    expect(screen.getByText('Last failure').nextElementSibling).toHaveTextContent('20 Feb 2027, 09:30 UTC (http_503)');
    expect(screen.getByRole('button', { name: 'Reconnect Outlook' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Send test email/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByText(SEND_AS)).toBeNull();
  });

  it('Send test mail posts JSON to the test route; Disconnect asks to confirm first', async () => {
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, outcome: 'sent' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(await load());
      fireEvent.click(screen.getByRole('button', { name: /^Send test email/ }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('/api/admin/mail/test');
      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Drops the stored sign-in/)).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Disconnect Outlook?' })).getByRole('button', { name: 'Disconnect' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect((fetchMock.mock.calls[1] as unknown as [string])[0]).toBe('/api/admin/mail/disconnect');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('needs reconnect: says so, offers Reconnect and Disconnect, no test mail', async () => {
    status({ state: 'needs_reconnect', connectedAt: '2027-02-01T08:00:00.000Z', lastErrorCode: 'invalid_grant', lastErrorAt: '2027-03-01T12:00:00.000Z' });
    render(await load());
    expect(screen.getByText('Needs reconnect', { selector: '[data-tone]' })).toBeInTheDocument();
    expect(screen.getByText('Microsoft no longer accepts the sign-in. No mail is sent until you connect again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect Outlook' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send test email/ })).toBeNull();
  });

  it.each([
    ['needs_reconnect', 'key_changed', 'The token key changed, so the stored sign-in can no longer be read. Connect again.'],
    ['needs_reconnect', 'token_unreadable', "The stored token can't be read; connect again."],
    ['not_connected', 'mailbox_differs', 'The connected mailbox differs from GRAPH_MAILBOX, so no mail is sent. Connect again as hello@podu.dev.'],
  ] as const)('%s because of %s: says why', async (state, problem, text) => {
    status({ state, problem, linked: true });
    render(await load());
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/Microsoft no longer accepts/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect Outlook' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
  });

  it('AUTH_URL missing: says so and offers no Connect button', async () => {
    status({ authUrlMissing: true });
    render(await load());
    expect(screen.getByRole('note')).toHaveTextContent('AUTH_URL needed');
    expect(screen.queryByRole('button', { name: /Connect Outlook/ })).toBeNull();
  });

  it('off_key with a stored row: only Disconnect, to clear the stale tokens', async () => {
    status({ state: 'off_key', linked: true });
    render(await load());
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Disconnect']);
  });

  it('SendAs denied: shows the Exchange hint', async () => {
    status({ state: 'connected', lastErrorCode: 'ErrorSendAsDenied', sendAsDenied: true, lastErrorAt: '2027-03-01T12:00:00.000Z' });
    render(await load());
    expect(screen.getByRole('note')).toHaveTextContent(SEND_AS);
  });

  it.each([
    ['off_config', 'Mail is not configured. Set GRAPH_TENANT_ID'],
    ['off_key', 'MAIL_TOKEN_KEY is missing or invalid'],
  ] as const)('%s: says why and offers no buttons', async (state, text) => {
    status({ state });
    render(await load());
    expect(screen.getByText('Off', { selector: '[data-tone]' })).toBeInTheDocument();
    expect(screen.getByText(new RegExp(text))).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it.each([
    ['connected', 'status', 'Connected as hello@podu.dev.'],
    ['wrong_mailbox', 'alert', 'Sign in as hello@podu.dev. That account was not saved.'],
    ['denied', 'alert', 'cancelled or refused'],
    ['setup', 'alert', "Microsoft refused the sign-in because of the app setup (consent or permissions). Check the Entra app 'Podu App Mail'."],
    ['expired', 'alert', 'Start again with Connect Outlook.'],
    ['failed', 'alert', 'could not be finished'],
    ['config', 'alert', 'MAIL_TOKEN_KEY'],
    ['blocked', 'alert', 'The request was blocked. Open Admin › Email on the dashboard address and try again.'],
  ])('?result=%s shows its message', async (result, role, text) => {
    render(await load({ result }));
    // The callout comes first; the actions keep their own (empty) status line after it.
    const el = screen.getAllByRole(role)[0];
    expect(el).toHaveTextContent(text);
    // Success is an ok callout; any failure is the danger callout.
    expect(el).toHaveAttribute('data-tone', result === 'connected' ? 'ok' : 'bad');
  });

  it('the banner shows once: after it renders, ?result= is dropped from the address (no new page load)', async () => {
    window.history.pushState(null, '', '/admin/mail?result=connected');
    const replace = vi.spyOn(window.history, 'replaceState');
    render(await load({ result: 'connected' }));
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Connected as hello@podu.dev.');
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    // null state, so Next.js syncs its router to the new URL (state carrying its __NA marker would skip the sync).
    expect(replace.mock.calls[0][0]).toBeNull();
    expect(replace.mock.calls[0][2]).toBe('/admin/mail');
    expect(window.location.search).toBe('');
    // The banner itself stays on screen until the next refresh.
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Connected as hello@podu.dev.');
  });

  it('without ?result= the address is left alone', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    render(await load());
    await new Promise((r) => setTimeout(r, 0));
    expect(replace).not.toHaveBeenCalled();
  });

  it('one plain OneDrive line: off without mail, one more permission, on with the last copy, the last failure', async () => {
    render(await load());
    expect(screen.getByText('OneDrive backup: off (mail is not connected).')).toBeInTheDocument();
    cleanupRender();
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z' });
    render(await load());
    expect(screen.getByText('OneDrive backup needs one more permission. Sign in again in Admin › Email.')).toBeInTheDocument();
    cleanupRender();
    h.oneDrive = { filesAllowed: true, run: { lastOkAt: new Date('2027-03-01T02:10:00Z'), lastErrorAt: null, lastError: null } };
    render(await load());
    expect(screen.getByText('OneDrive backup: on, last copy 2027-03-01.')).toBeInTheDocument();
    cleanupRender();
    h.oneDrive = { filesAllowed: true, run: { lastOkAt: null, lastErrorAt: new Date('2027-03-01T02:10:00Z'), lastError: 'http_403' } };
    render(await load());
    expect(screen.getByText('OneDrive backup failed last time (http_403).')).toBeInTheDocument();
  });

  it('the OneDrive facts not readable: no line, the page still renders', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.oneDrive = new Error('column "granted_scopes" does not exist');
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z' });
    render(await load());
    expect(screen.queryByText(/OneDrive/)).toBeNull();
    expect(screen.getByText(/Sending as/)).toBeInTheDocument();
  });

  it('an unknown ?result= shows nothing (and is never echoed)', async () => {
    render(await load({ result: '<script>x</script>' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/script/)).toBeNull();
  });

  it('status not readable (migration not applied): a plain alert, the page still renders', async () => {
    h.status = new Error('relation "mail_connection" does not exist');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(await load());
    expect(screen.getByRole('alert')).toHaveTextContent('migration 0007');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('buttons: Reconnect, Send test email (to MAIL_ADMIN_TO when set) and Disconnect, each named; Sends as shows MAIL_FROM', async () => {
    vi.stubEnv('MAIL_ADMIN_TO', 'owner@podu.dev');
    vi.stubEnv('MAIL_FROM', 'noreply@podu.dev');
    status({ state: 'connected', connectedAt: '2027-02-01T08:00:00.000Z' });
    render(await load());
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Reconnect Outlook', 'Send test email to owner@podu.dev', 'Disconnect']);
    expect(screen.getByText('Sends as').nextElementSibling).toHaveTextContent('noreply@podu.dev');
    expect(screen.getByText('Token').nextElementSibling).toHaveTextContent('Stored encrypted');
  });
});

// The mail line on the Admin dashboard is now an item of Overview's "Needs you" list: tests/admin/overview.test.ts
// (mailProblem, needsYou) and tests/ui/admin-ops-pages.test.tsx (the rendered link).
