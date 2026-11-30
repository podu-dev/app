import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ user: null as null | { id: number; login: string } }));
vi.mock('@/lib/api/http', () => ({ sessionUser: async () => h.user }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true, now: () => new Date('2026-11-23T12:00:00Z') }) }));
vi.mock('@/lib/auth/sign-out', () => ({ signOutAction: vi.fn() }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const accountProfile = vi.fn();
vi.mock('@/lib/account/profile', () => ({ accountProfile: (...a: unknown[]) => accountProfile(...a) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import AccountPage from '@/app/(dash)/account/page';
import { DeleteAccount } from '@/app/(dash)/account/delete-account';
import { NotificationSettings } from '@/app/(dash)/account/notifications';

const PROFILE = {
  id: 1234567,
  login: 'alice',
  email: 'alice@example.com',
  githubSince: '2024-03-14T00:00:00.000Z',
  memberSince: '2026-11-01T09:00:00.000Z',
  lastSignIn: '2026-11-22T10:00:00.000Z',
  banned: false,
  notifyHealth: true,
  limit: 5,
  personalLimit: false,
  providers: [
    { provider: 'github', login: 'alice' },
    { provider: 'gitlab', login: 'alice-gl' },
  ],
};
const reserved = { name: 'alice-blog', state: { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted', daysLeft: 13 }, reservedUntil: '2026-12-06T10:00:00.000Z' };
const live = { name: 'alice', state: { key: 'live', label: 'Live', tone: 'ok' }, reservedUntil: null };
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.user = { id: 1234567, login: 'alice' };
  listMyPods.mockResolvedValue([live, reserved]);
  accountProfile.mockResolvedValue(PROFILE);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('Account and data page', () => {
  it('signed out → sign-in', async () => {
    h.user = null;
    await expect(AccountPage()).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Faccount');
  });

  it('the account, its linked sign-ins, member dates and the sign-out button', async () => {
    render(await AccountPage());
    expect(screen.getByRole('heading', { level: 1, name: 'Account and data' })).toBeInTheDocument();
    const facts = Object.fromEntries(screen.getAllByRole('term').map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(facts).toEqual({
      Username: '@alice',
      'Sign in with': 'GitHub @aliceGitLab @alice-gl',
      'Account id': '1234567',
      'On GitHub since': '14 Mar 2024 (2 years, 8 months)',
      'Podu member since': '1 Nov 2026',
      'Last sign-in': '22 Nov 2026',
      Email: 'alice@example.com',
    });
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('linked sign-ins: one item per provider with its mark (decorative) and "GitHub @alice" for screen readers and the tooltip', async () => {
    render(await AccountPage());
    const items = within(screen.getByRole('list', { name: 'Linked sign-ins' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['GitHub @alice', 'GitLab @alice-gl']);
    expect(within(items[1]).getByTitle('GitLab @alice-gl').querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(within(items[1]).getByText('GitLab')).toHaveClass('sr-only');
  });

  it('a GitLab-first account names GitLab for the account date; no linked row reads "None linked"', async () => {
    accountProfile.mockResolvedValue({ ...PROFILE, providers: [{ provider: 'gitlab', login: 'alice-gl' }] });
    const { unmount } = render(await AccountPage());
    expect(screen.getByText('On GitLab since')).toBeInTheDocument();
    unmount();
    accountProfile.mockResolvedValue({ ...PROFILE, providers: [], email: null });
    render(await AccountPage());
    expect(screen.getByText('None linked')).toBeInTheDocument();
    expect(screen.getByText('Account made')).toBeInTheDocument();
    expect(screen.getByText('None shared')).toBeInTheDocument();
  });

  it('pod limit: meter, every pod linked with its state, the reserved countdown; a personal limit without any reason', async () => {
    accountProfile.mockResolvedValue({ ...PROFILE, limit: 12, personalLimit: true });
    render(await AccountPage());
    expect(screen.getByRole('meter', { name: 'Pods used' })).toHaveAttribute('aria-valuetext', '2 of 12 pods');
    expect(screen.getByText('Your account has a personal limit of 12 pods.')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Your pods' })).getAllByRole('listitem');
    expect(within(items[0]).getByRole('link')).toHaveAttribute('href', '/pods/alice');
    expect(items[0]).toHaveTextContent('Live');
    expect(items[1]).toHaveTextContent('Reserved13 days left · Point it by 6 Dec 2026');
    expect(within(items[1]).getByRole('link')).toHaveAttribute('href', '/pods/alice-blog');
  });

  it('what we keep: privacy@ for a copy, the Privacy Policy on www, no made-up export', async () => {
    render(await AccountPage());
    const keep = screen.getByRole('heading', { name: 'What we keep' }).parentElement!;
    expect(within(keep).getByRole('link', { name: 'privacy@podu.dev' })).toHaveAttribute('href', 'mailto:privacy@podu.dev');
    expect(within(keep).getByText(/For a copy of your data/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://www.podu.dev/privacy');
    expect(screen.queryByText(/download/i)).toBeNull();
  });

  it('notifications: health alerts as a switch in its current state; reminders and decisions always on and disabled', async () => {
    accountProfile.mockResolvedValue({ ...PROFILE, notifyHealth: false });
    render(await AccountPage());
    const health = screen.getByRole('switch', { name: 'Health alerts' });
    expect(health).toHaveAttribute('aria-checked', 'false');
    expect(health).toBeEnabled();
    for (const name of ['Reminders before a release', 'Decisions and takedowns']) {
      const sw = screen.getByRole('switch', { name });
      expect(sw).toHaveAttribute('aria-checked', 'true');
      expect(sw).toBeDisabled();
      expect(sw).toHaveAccessibleDescription(/^Always on\./);
    }
  });

  it('the delete row counts every pod: disabled while any remain', async () => {
    render(await AccountPage());
    expect(screen.getByRole('button', { name: 'Delete account…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete account…' })).toHaveAccessibleDescription(/Release your 2 pods first/);
  });

  it('the account row is gone: an error state, no settings', async () => {
    accountProfile.mockResolvedValue(null);
    render(await AccountPage());
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't find your account");
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('Notification settings', () => {
  it('turning health alerts off sends PATCH and says so', async () => {
    fetchMock.mockReturnValue(reply({ ok: true, notifyHealth: false }));
    render(<NotificationSettings initialHealth email="alice@example.com" />);
    fireEvent.click(screen.getByRole('switch', { name: 'Health alerts' }));
    expect(await screen.findByText('Health alerts are off.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Health alerts' })).toHaveAttribute('aria-checked', 'false');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/account/notifications');
    expect(init).toMatchObject({ method: 'PATCH', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(init.body)).toEqual({ notifyHealth: false });
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();
  });

  it('while saving, the switch keeps keyboard focus (not disabled, so the browser does not drop focus) and ignores more presses', async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((r) => (finish = r)));
    render(<NotificationSettings initialHealth email="alice@example.com" />);
    const sw = screen.getByRole('switch', { name: 'Health alerts' });
    sw.focus();
    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-busy', 'true');
    expect(sw).toBeEnabled();
    expect(sw).toHaveFocus();
    fireEvent.click(sw);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sw).toHaveAttribute('aria-checked', 'false');
    finish(new Response(JSON.stringify({ ok: true, notifyHealth: false }), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await screen.findByText('Health alerts are off.')).toBeInTheDocument();
    expect(sw).toHaveFocus();
  });

  it('a failed save puts the switch back and shows the error', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Too many changes. Wait a minute and try again.' }, 429));
    render(<NotificationSettings initialHealth email={null} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Health alerts' }));
    expect(await screen.findByText('Too many changes. Wait a minute and try again.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Health alerts' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/doesn't share an email address/)).toBeInTheDocument();
  });
});

describe('Delete my account', () => {
  it('banned: no button, privacy@ only', () => {
    render(<DeleteAccount login="Alice" pods={0} banned />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/This account is banned, so it can.t be deleted here\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'privacy@podu.dev' })).toHaveAttribute('href', 'mailto:privacy@podu.dev');
  });

  it('with no pods: the dialog unlocks on the typed username, posts it and goes home', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }));
    const go = vi.fn();
    render(<DeleteAccount login="Alice" pods={0} banned={false} go={go} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete your account?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete account' });
    const box = within(dialog).getByLabelText('Type Alice to confirm');
    expect(box).toHaveFocus();
    expect(confirm).toBeDisabled();
    fireEvent.change(box, { target: { value: 'Alic' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(box, { target: { value: 'Alice' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/account/delete');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(init.body)).toEqual({ confirm: 'Alice' });
  });

  it('an API refusal shows in the dialog and nothing navigates', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Delete your pods first.' }, 409));
    const go = vi.fn();
    render(<DeleteAccount login="alice" pods={0} banned={false} go={go} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    fireEvent.change(screen.getByLabelText('Type alice to confirm'), { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByText('Delete your pods first.')).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
  });

  it('with pods left: the button is disabled and its description says why, with privacy@ for taken-down pods', () => {
    render(<DeleteAccount login="Alice" pods={1} banned={false} />);
    const b = screen.getByRole('button', { name: 'Delete account…' });
    expect(b).toBeDisabled();
    expect(b).toHaveAccessibleDescription(/Release your pod first\. A pod that was taken down can.t be released; write to privacy@podu\.dev ?\./);
    expect(screen.getByRole('link', { name: 'privacy@podu.dev' })).toHaveAttribute('href', 'mailto:privacy@podu.dev');
  });

  it('Cancel and Escape close the dialog without a request, and focus goes back to the button', async () => {
    render(<DeleteAccount login="Alice" pods={0} banned={false} />);
    const opener = () => screen.getByRole('button', { name: 'Delete account…' });
    opener().focus();
    fireEvent.click(opener());
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(opener()).toHaveFocus());
    opener().focus();
    fireEvent.click(opener());
    fireEvent.keyDown(screen.getByLabelText('Type Alice to confirm'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(opener()).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the typed login must match exactly in the dialog (the server also accepts any case)', () => {
    render(<DeleteAccount login="Alice" pods={0} banned={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Type Alice to confirm'), { target: { value: ' Alice ' } });
    expect(within(dialog).getByRole('button', { name: 'Delete account' })).toBeEnabled();
  });
});
