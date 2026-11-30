import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { fireEvent, render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ user: null as null | { id: number; login: string }, refresh: vi.fn() }));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/lib/api/http', () => ({ sessionUser: async () => (await import('../helpers/session')).asSignedIn(h.user) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true }) }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const accountProfile = vi.fn();
vi.mock('@/lib/account/profile', () => ({ accountProfile: (...a: unknown[]) => accountProfile(...a) }));
const rc = vi.hoisted(() => ({ preloadRecaptcha: vi.fn(), getV3Token: vi.fn(async () => 'v3-token'), renderV2: vi.fn(async () => 'v2-token') }));
vi.mock('@/lib/recaptcha-client', () => rc);
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: h.refresh, push: vi.fn() }),
}));

import NewRequestPage from '@/app/(dash)/requests/new/page';

const server = { name: 'alice', host: 'server', status: 'active', records: { '@': { A: ['203.0.113.10'] } } };
const vercel = { name: 'alice-docs', host: 'vercel', status: 'active', records: { '@': { CNAME: 'cname.vercel-dns.com' } } };
const gone = { name: 'old', host: 'server', status: 'suspended', records: { '@': { A: ['203.0.113.11'] } } };
const page = async (params: Record<string, string> = {}) => render(await NewRequestPage({ searchParams: Promise.resolve(params) }));
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
let apiReply: () => Response;
const sendButton = () => screen.getByRole('button', { name: 'Send request' });
const posts = () => fetchMock.mock.calls.filter(([u]) => u !== '/api/claim/check');

beforeEach(() => {
  h.user = { id: 7, login: 'alice' };
  h.refresh.mockReset();
  listMyPods.mockResolvedValue([server, vercel, gone]);
  accountProfile.mockResolvedValue({ banned: false });
  apiReply = () => reply({ ok: true }, 201);
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/claim/check') {
      const name = JSON.parse(String(init?.body)).name as string;
      return reply(name.length === 2 ? { status: 'request', message: 'Available on request.' } : { status: 'free' });
    }
    return apiReply();
  });
  vi.stubGlobal('fetch', fetchMock);
  rc.getV3Token.mockClear();
  rc.renderV2.mockClear();
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});

describe('New request page', () => {
  it('signed out → sign-in with the query kept', async () => {
    h.user = null;
    await expect(NewRequestPage({ searchParams: Promise.resolve({ kind: 'ns' }) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Frequests%2Fnew%3Fkind%3Dns');
  });

  it('kind tabs in the URL; Email (MX) first by default', async () => {
    await page();
    const tabs = within(screen.getByRole('navigation', { name: 'Request type' })).getAllByRole('link');
    expect(tabs.map((t) => [t.textContent, t.getAttribute('href'), t.getAttribute('aria-current')])).toEqual([
      ['Email (MX)', '/requests/new?kind=mx', 'page'],
      ['Nameservers (NS)', '/requests/new?kind=ns', null],
      ['Reserved name', '/requests/new?kind=name', null],
    ]);
    expect(screen.getByRole('form', { name: 'Request email (MX)' })).toBeInTheDocument();
  });

  it('switching kind keeps ?pod=', async () => {
    await page({ kind: 'ns', pod: 'alice' });
    const tabs = within(screen.getByRole('navigation', { name: 'Request type' })).getAllByRole('link');
    expect(tabs.map((t) => t.getAttribute('href'))).toEqual(['/requests/new?kind=mx&pod=alice', '/requests/new?kind=ns&pod=alice', '/requests/new?kind=name&pod=alice']);
  });

  it.each([
    ['mx', "Tell us what you'll use it for. A person reads every request."],
    ['ns', "Tell us what you'll use it for. A person reads every request."],
    ['name', "We approve unless the name is tied to a brand you don't own."],
  ])('%s: the reason hint fits the kind (the brand line only on names)', async (kind, hint) => {
    const { container } = await page({ kind });
    const why = screen.getByLabelText('What will you use it for?');
    const ids = (why.getAttribute('aria-describedby') ?? '').split(' ');
    const text = ids.map((id) => container.querySelector(`[id="${id}"]`)?.textContent ?? '').join(' ');
    expect(text).toContain(`10 to 500 characters. ${hint}`);
    if (kind !== 'name') expect(container.textContent).not.toContain('tied to a brand you');
  });

  it('MX: only A-record pods that can take a request; the API rules run first with their messages', async () => {
    await page({ kind: 'mx' });
    const pod = screen.getByRole('combobox', { name: 'Pod' });
    expect(within(pod).getAllByRole('option').map((o) => o.textContent)).toEqual(['alice.podu.dev']);
    fireEvent.click(sendButton());
    expect(await screen.findByText('Add 1 to 5 MX records.')).toBeInTheDocument();
    expect(screen.getByLabelText('MX records your provider gives you')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText('MX records your provider gives you'), { target: { value: '0 Alice.mail.protection.outlook.com.' } });
    fireEvent.click(sendButton());
    expect(await screen.findByText('Tell us why in 10 to 500 characters.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Email provider' }), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: 'Contact address for my portfolio' } });
    fireEvent.click(sendButton());
    expect(await screen.findByText('Name your email provider in 2 to 60 characters.')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it('MX: sends the normalised body, then confirms with a link to the row in Requests and refreshes the counts', async () => {
    await page({ kind: 'mx', pod: 'alice' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Email provider' }), { target: { value: 'Google Workspace' } });
    fireEvent.change(screen.getByLabelText('MX records your provider gives you'), { target: { value: '1 SMTP.google.com.' } });
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: '  Team email for my project  ' } });
    fireEvent.click(sendButton());
    expect(await screen.findByRole('heading', { name: 'Request sent' })).toHaveFocus();
    const [url, init] = posts()[0];
    expect(url).toBe('/api/mx-requests');
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(init.body)).toEqual({ podName: 'alice', mailServers: [{ priority: 1, host: 'smtp.google.com' }], provider: 'Google Workspace', reason: 'Team email for my project' });
    expect(screen.getByRole('link', { name: 'See the request' })).toHaveAttribute('href', '/requests#mx-alice');
    expect(h.refresh).toHaveBeenCalled();
  });

  it('MX: an API refusal shows its message and keeps the form', async () => {
    apiReply = () => reply({ error: 'This pod already has an open request.' }, 409);
    await page({ kind: 'mx' });
    fireEvent.change(screen.getByLabelText('MX records your provider gives you'), { target: { value: '10 mx.example.com' } });
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: 'Contact address for my portfolio' } });
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('This pod already has an open request.');
    expect(sendButton()).toBeEnabled();
  });

  it('MX with no pod on A records: says what to do instead of a form', async () => {
    listMyPods.mockResolvedValue([vercel]);
    await page({ kind: 'mx' });
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getByText(/Email needs a pod on your own server/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to My Pods' })).toHaveAttribute('href', '/pods');
  });

  it('NS: the delegation warning, every pod that can take a request, POST /api/ns-requests', async () => {
    await page({ kind: 'ns', pod: 'alice-docs' });
    expect(screen.getByText('Delegation replaces every other record.')).toBeInTheDocument();
    const pod = screen.getByRole('combobox', { name: 'Pod' }) as HTMLSelectElement;
    expect(within(pod).getAllByRole('option').map((o) => o.textContent)).toEqual(['alice.podu.dev', 'alice-docs.podu.dev']);
    expect(pod.value).toBe('alice-docs');
    fireEvent.change(screen.getByLabelText('Your nameservers'), { target: { value: 'ns1.example.com' } });
    fireEvent.click(sendButton());
    expect(await screen.findByText('Enter 2 to 6 nameservers.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Your nameservers'), { target: { value: 'NS1.example.com\nns2.example.com.' } });
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: 'Email and sub-names for my project' } });
    fireEvent.click(sendButton());
    await screen.findByRole('heading', { name: 'Request sent' });
    const [url, init] = posts()[0];
    expect(url).toBe('/api/ns-requests');
    expect(JSON.parse(init.body)).toEqual({ podName: 'alice-docs', nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Email and sub-names for my project' });
    expect(screen.getByRole('link', { name: 'See the request' })).toHaveAttribute('href', '/requests#ns-alice-docs');
  });

  it('Reserved name: live check; a free name points to Claim and is not sent', async () => {
    await page({ kind: 'name', name: 'Bob' });
    expect(screen.getByLabelText('Name')).toHaveValue('bob');
    const link = await screen.findByRole('link', { name: 'Claim it now' });
    expect(link).toHaveAttribute('href', '/claim?name=bob');
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: 'A good reason here' } });
    fireEvent.click(sendButton());
    expect(await screen.findByText('That name is free. Claim it now.')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it('Reserved name: sends name, reason and the v3 token; the API’s v2 challenge renders the box and resends with its token', async () => {
    let first = true;
    apiReply = () => {
      if (first) {
        first = false;
        return reply({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: 'signed-challenge' }, 400);
      }
      return reply({ ok: true }, 201);
    };
    await page({ kind: 'name', name: 'ab' });
    expect(await screen.findByText('Available on request.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('What will you use it for?'), { target: { value: 'My initials for my site' } });
    fireEvent.click(sendButton());
    await screen.findByRole('heading', { name: 'Request sent' });
    expect(rc.getV3Token).toHaveBeenCalledWith('name_request');
    expect(rc.renderV2).toHaveBeenCalledTimes(1);
    const bodies = posts().map(([, init]) => JSON.parse(init.body));
    expect(bodies).toEqual([
      { name: 'ab', reason: 'My initials for my site', recaptchaToken: 'v3-token' },
      { name: 'ab', reason: 'My initials for my site', recaptchaV2Token: 'v2-token', challengeToken: 'signed-challenge' },
    ]);
    expect(posts()[0][0]).toBe('/api/name-requests');
    expect(screen.getByRole('link', { name: 'See the request' })).toHaveAttribute('href', '/requests#name-ab');
  });

  it('early access, a non-admin: every form shows its launch date and Send is disabled', async () => {
    process.env.PRELAUNCH = '1';
    for (const [kind, reason] of [['mx', 'Email (MX) requests open on 9 February 2027.'], ['ns', 'NS delegation opens on 9 February 2027.'], ['name', 'Name requests open on 9 February 2027.']]) {
      const { unmount } = await page({ kind });
      const b = sendButton();
      expect(b).toBeDisabled();
      expect(b).toHaveAccessibleDescription(reason);
      expect(screen.queryByText(/As an admin/)).toBeNull();
      unmount();
    }
  });

  it('early access, an admin: Send works and the page says it is a real test', async () => {
    process.env.PRELAUNCH = '1';
    setFakeAdmins(7);
    await page({ kind: 'ns' });
    expect(sendButton()).toBeEnabled();
    expect(screen.getByText(/As an admin you can send one now to test/)).toBeInTheDocument();
  });

  it('after launch nobody sees the admin note', async () => {
    process.env.PRELAUNCH = '';
    setFakeAdmins(7);
    await page({ kind: 'mx' });
    expect(screen.queryByText(/As an admin/)).toBeNull();
  });

  it('a banned account: Send is disabled with the reason', async () => {
    accountProfile.mockResolvedValue({ banned: true });
    await page({ kind: 'ns' });
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription("Your account can't send requests.");
  });

  it('never reflects the query: an unknown kind falls back to MX, a foreign pod is not selected', async () => {
    await page({ kind: '<script>', pod: 'someone-else' });
    expect(screen.getByRole('form', { name: 'Request email (MX)' })).toBeInTheDocument();
    expect((screen.getByRole('combobox', { name: 'Pod' }) as HTMLSelectElement).value).toBe('alice');
    expect(document.body.innerHTML).not.toContain('<script>');
  });
});
